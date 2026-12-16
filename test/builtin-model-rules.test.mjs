// The suite's builtin intelligent-configuration rules: apply must be
// idempotent (ZCode restores zcode-builtin.json on every self-update, so
// install() re-runs it each pass), update only rules the suite itself owns
// (dedupe key = exact modelMatch), and remove must strip exactly those rules
// — never a backup rollback, so app-owned rules added in between survive.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateState, makeFixture, resetOfficial } from "./helpers.mjs";
import { runEnsure } from "../src/repair/ensure.mjs";
import { writePending, readPending } from "../src/core/manifest.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BUILTIN_MODEL_RULES, BUILTIN_REVISION_PIN, applyBuiltinModelRules, removeBuiltinModelRules } from "../src/patch/builtin-model-rules.mjs";

const tmpRoot = isolateState();
const { install, restore } = await import("../src/patch/apply.mjs");
const notRunning = () => false;

function suiteState() {
  return JSON.parse(fs.readFileSync(path.join(process.env.ZCODE_SUITE_STATE_DIR, "state.json"), "utf8"));
}

function makeBuiltinFile(dir) {
  const official = {
    modelMatch: ".*glm-5\\.3.*",
    config: { properties: { contextWindow: 1000000, inputFormat: { supportsText: true } } },
  };
  const cfg = {
    schemaVersion: 1,
    revision: 44,
    config: {
      providerConfigRules: { templateRules: [], providerRules: [] },
      modelConfigRules: {
        modelRules: [{ modelMatch: ".*", config: { enabled: true, properties: { contextWindow: 1000000 } } }, official],
        modelApiRules: [],
        providerSiteRules: [],
        templateModelRules: [],
        builtinProviderModelRules: [],
      },
    },
  };
  const p = path.join(dir, "zcode-builtin.json");
  fs.writeFileSync(p, JSON.stringify(cfg, null, 2));
  return { path: p, official: JSON.parse(JSON.stringify(official)) };
}

function ruleMatchesOf(p) {
  const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
  return cfg.config.modelConfigRules.modelRules.map(r => String(r?.modelMatch ?? ""));
}

test("apply appends the suite rules once and a second apply is a byte-level no-op", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-bmr-"));
  const f = makeBuiltinFile(dir);
  const r1 = applyBuiltinModelRules({ builtinPath: f.path });
  assert.equal(r1.ok, true);
  assert.equal(r1.added, BUILTIN_MODEL_RULES.length);
  assert.equal(r1.updated, 0);
  const matches = ruleMatchesOf(f.path);
  assert.equal(matches.length, 2 + BUILTIN_MODEL_RULES.length);
  for (const r of BUILTIN_MODEL_RULES) assert.ok(matches.includes(r.modelMatch), `missing ${r.modelMatch}`);
  // revision pinned above any server release; the pre-pin value recorded for remove()
  const pinned = JSON.parse(fs.readFileSync(f.path, "utf8"));
  assert.equal(pinned.revision, BUILTIN_REVISION_PIN);
  assert.equal(BUILTIN_REVISION_PIN, 9999);
  assert.equal(suiteState().builtinModelRules[path.resolve(f.path)].revision, 44);
  assert.ok(fs.existsSync(f.path + ".model-rules.bak"), "backup must exist after a change");

  const before = fs.readFileSync(f.path, "utf8");
  const r2 = applyBuiltinModelRules({ builtinPath: f.path });
  assert.equal(r2.noop, true);
  assert.equal(r2.added, 0);
  assert.equal(fs.readFileSync(f.path, "utf8"), before, "a no-op apply must not rewrite the file");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("apply updates a drifted suite rule in place and leaves app rules untouched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-bmr-"));
  const f = makeBuiltinFile(dir);
  applyBuiltinModelRules({ builtinPath: f.path });
  // simulate an older suite data version on disk (e.g. pre-xhigh gemini rule)
  const cfg = JSON.parse(fs.readFileSync(f.path, "utf8"));
  const gem = cfg.config.modelConfigRules.modelRules.find(r => r.modelMatch === ".*gemini.*");
  gem.config.optionSpecs.reasoningLevel.values = ["low", "medium", "high"];
  fs.writeFileSync(f.path, JSON.stringify(cfg, null, 2));

  const r = applyBuiltinModelRules({ builtinPath: f.path });
  assert.equal(r.updated, 1);
  assert.equal(r.added, 0);
  const after = JSON.parse(fs.readFileSync(f.path, "utf8"));
  const gem2 = after.config.modelConfigRules.modelRules.find(r => r.modelMatch === ".*gemini.*");
  assert.deepEqual(gem2.config.optionSpecs.reasoningLevel.values, ["low", "medium", "high", "xhigh"]);
  // the app's own rule kept its exact bytes (key order included)
  const glm = after.config.modelConfigRules.modelRules.find(r => r.modelMatch === f.official.modelMatch);
  assert.equal(JSON.stringify(glm.config), JSON.stringify(f.official.config));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("remove strips exactly the suite rules, never the app's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-bmr-"));
  const f = makeBuiltinFile(dir);
  applyBuiltinModelRules({ builtinPath: f.path });
  const r = removeBuiltinModelRules({ builtinPath: f.path });
  assert.equal(r.removed, BUILTIN_MODEL_RULES.length);
  const cfg = JSON.parse(fs.readFileSync(f.path, "utf8"));
  const rules = cfg.config.modelConfigRules.modelRules;
  assert.equal(rules.length, 2);
  assert.deepEqual(rules.map(x => x.modelMatch), [".*", f.official.modelMatch]);
  // the pin is undone too — a pinned-but-empty table would block server updates
  assert.equal(cfg.revision, 44);
  assert.equal(suiteState().builtinModelRules?.[path.resolve(f.path)], undefined);
  const r2 = removeBuiltinModelRules({ builtinPath: f.path });
  assert.equal(r2.noop, true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("install applies the builtin rules and restore removes them", async () => {
  const fx = makeFixture(tmpRoot);
  fs.mkdirSync(path.join(fx.resourcesDir, "config", "provider"), { recursive: true });
  const f = makeBuiltinFile(path.join(fx.resourcesDir, "config", "provider"));

  const inst = await install({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  assert.ok(inst.note.includes("智能配置规则已更新"), `install note should mention the rules: ${inst.note}`);
  assert.equal(ruleMatchesOf(f.path).length, 2 + BUILTIN_MODEL_RULES.length);
  assert.equal(JSON.parse(fs.readFileSync(f.path, "utf8")).revision, BUILTIN_REVISION_PIN);

  const reinst = await install({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  assert.equal(reinst.noop, true);
  assert.ok(!reinst.note.includes("智能配置规则已更新"), "re-install must not report rule churn");

  const res = await restore({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  assert.ok(res.note.includes("智能配置已清理"), `restore note should mention cleanup: ${res.note}`);
  const cfg = JSON.parse(fs.readFileSync(f.path, "utf8"));
  assert.deepEqual(cfg.config.modelConfigRules.modelRules.map(x => x.modelMatch), [".*", f.official.modelMatch]);
  assert.equal(cfg.revision, 44, "restore must unpin the revision");
});

function fixtureDir() {
  return fs.mkdtempSync(path.join(tmpRoot, "builtin-"));
}
function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("migrate legacy bundled and runtime pins to exactly 9999 without dry-run writes", () => {
  const dir = fixtureDir();
  const f = makeBuiltinFile(dir);
  const runtimeProviderDir = path.join(dir, "provider");
  const cacheDir = path.join(runtimeProviderDir, "windows-x86_64", "4.2.1", "endpoint-test");
  fs.mkdirSync(cacheDir, { recursive: true });
  const cache = makeBuiltinFile(cacheDir);
  for (const file of [f.path, cache.path]) {
    const cfg = readJSON(file);
    cfg.revision = 999999;
    cfg.config.modelConfigRules.modelRules.push(...BUILTIN_MODEL_RULES.slice(0, 6));
    fs.writeFileSync(file, JSON.stringify(cfg));
  }
  const stateFile = path.join(process.env.ZCODE_SUITE_STATE_DIR, "state.json");
  fs.writeFileSync(stateFile, JSON.stringify({ ...suiteState(), builtinRulesOriginalRevision: 47 }));
  const before = fs.readFileSync(f.path, "utf8");
  const stateBefore = fs.readFileSync(stateFile, "utf8");
  const preview = applyBuiltinModelRules({ builtinPath: f.path, runtimeProviderDir, dryRun: true });
  assert.equal(preview.files.length, 2);
  assert.equal(preview.revisionPinned, true);
  assert.equal(fs.readFileSync(f.path, "utf8"), before);
  assert.equal(fs.readFileSync(stateFile, "utf8"), stateBefore);
  assert.equal(fs.existsSync(f.path + ".model-rules.bak"), false);
  const result = applyBuiltinModelRules({ builtinPath: f.path, runtimeProviderDir });
  assert.equal(result.files.length, 2);
  for (const file of [f.path, cache.path]) {
    const cfg = readJSON(file);
    assert.equal(cfg.revision, 9999);
    assert.deepEqual(cfg.config.modelConfigRules.modelRules.slice(-BUILTIN_MODEL_RULES.length), BUILTIN_MODEL_RULES);
  }
  assert.equal(applyBuiltinModelRules({ builtinPath: f.path, runtimeProviderDir }).noop, true);
  removeBuiltinModelRules({ builtinPath: f.path, runtimeProviderDir });
  for (const file of [f.path, cache.path]) assert.equal(readJSON(file).revision, 47);
});

test("restore colliding official rules and refresh the baseline after an upstream update", () => {
  const f = makeBuiltinFile(fixtureDir());
  const cfg = readJSON(f.path);
  const official = { modelMatch: ".*gpt-6-astra.*", config: { properties: { contextWindow: 42 } } };
  cfg.config.modelConfigRules.modelRules.push(official);
  fs.writeFileSync(f.path, JSON.stringify(cfg));
  applyBuiltinModelRules({ builtinPath: f.path });
  const pinned = readJSON(f.path);
  const upstream = { modelMatch: ".*new-official-model.*", config: { enabled: true } };
  pinned.config.modelConfigRules.modelRules.unshift(upstream);
  fs.writeFileSync(f.path, JSON.stringify(pinned));
  removeBuiltinModelRules({ builtinPath: f.path });
  const restored = readJSON(f.path);
  assert.ok(restored.config.modelConfigRules.modelRules.some(rule => JSON.stringify(rule) === JSON.stringify(official)));
  assert.ok(restored.config.modelConfigRules.modelRules.some(rule => rule.modelMatch === upstream.modelMatch));
  assert.equal(restored.revision, 44);
  applyBuiltinModelRules({ builtinPath: f.path });
  cfg.revision = 52;
  fs.writeFileSync(f.path, JSON.stringify(cfg));
  applyBuiltinModelRules({ builtinPath: f.path });
  removeBuiltinModelRules({ builtinPath: f.path });
  assert.deepEqual(readJSON(f.path), cfg, "restore must return this release's official rules/revision");
});

test("reinstall and ensure repair builtin-only updates, respecting running and check-only modes", async () => {
  const fx = makeFixture(fixtureDir());
  const dir = path.join(fx.resourcesDir, "config", "provider");
  fs.mkdirSync(dir, { recursive: true });
  const f = makeBuiltinFile(dir);
  await install({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  makeBuiltinFile(dir);
  const before = fs.readFileSync(f.path, "utf8");
  await assert.rejects(install({ resourcesOverride: fx.resourcesDir, _isRunning: () => true }), /ZCode 正在运行/);
  assert.equal(fs.readFileSync(f.path, "utf8"), before);
  const repaired = await install({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  assert.ok(repaired.note.includes("智能配置规则已更新"));
  assert.equal(readJSON(f.path).revision, 9999);
  makeBuiltinFile(dir);
  const context = { asarPath: fx.asarPath, waitStableMs: 0 };
  writePending({ reason: "existing-deferred-repair", asarPath: fx.asarPath });
  const pendingBefore = readPending();
  assert.equal((await runEnsure({ ...context, isRunning: notRunning, allowPatch: false })).action, "needs-patch");
  assert.deepEqual(readPending(), pendingBefore, "check-only must preserve pending state");
  assert.equal(fs.readFileSync(f.path, "utf8"), before);
  assert.equal((await runEnsure({ ...context, isRunning: () => true })).action, "deferred-running");
  assert.equal(fs.readFileSync(f.path, "utf8"), before);
  assert.equal((await runEnsure({ ...context, isRunning: notRunning })).action, "reconfigured");
  assert.equal(readJSON(f.path).revision, 9999);
  resetOfficial(fx.asarPath, fx.officialSrc);
  const restored = await restore({ resourcesOverride: fx.resourcesDir, _isRunning: notRunning });
  assert.ok(restored.note.includes("智能配置已清理"));
  assert.equal(readJSON(f.path).revision, 44, "restore fast path must also remove model rules");
});

test("CLI --remove dispatches removal and --dry-run leaves config/state untouched", () => {
  const fx = makeFixture(fixtureDir());
  const dir = path.join(fx.resourcesDir, "config", "provider");
  fs.mkdirSync(dir, { recursive: true });
  const f = makeBuiltinFile(dir);
  applyBuiltinModelRules({ builtinPath: f.path });
  const before = fs.readFileSync(f.path, "utf8");
  const cli = fileURLToPath(new URL("../bin/zcode-suite.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [cli, "model-rules", "--remove", "--dry-run", "--resources", fx.resourcesDir], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /预览：清理/);
  assert.equal(fs.readFileSync(f.path, "utf8"), before);
});

test("latest model overrides use specific effort levels, output limits, and literal versions", () => {
  const matches = id => BUILTIN_MODEL_RULES.filter(rule => new RegExp(rule.modelMatch).test(id));
  const sol = matches("openai/gpt-6.1-sol").at(-1).config;
  assert.deepEqual(sol.optionSpecs.reasoningLevel.values, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(sol.optionSpecs.maxOutputTokens.max, 128000);
  assert.ok(!matches("gpt-6x1-sol").some(rule => rule.modelMatch.includes("sol")));
  assert.equal(matches("gpt-6-astra").at(-1).config.properties.contextWindow, 1050000);
  assert.equal(matches("claude-haiku-5-5").at(-1).config.properties.contextWindow, 1000000);
  assert.equal(matches("MiniMax-M3.1-Flash").at(-1).config.optionSpecs.maxOutputTokens.max, 512000);
  assert.equal(matches("minimax-m4").at(-1).config.optionSpecs.maxOutputTokens.max, 256000);
  assert.equal(matches("MiniMax-M3.1-Flash-Preview").length, 0);
  assert.equal(matches("qwen3.8-omni-flash").at(-1).config.properties.inputFormat.supportsAudio, true);
  assert.equal(matches("glm-5.4").at(-1).config.properties.contextWindow, 1000000);
  for (const rule of matches("gpt-6.1-sol")) assert.equal(rule.config.optionSpecs.reasoningLevel.map, undefined);
});
