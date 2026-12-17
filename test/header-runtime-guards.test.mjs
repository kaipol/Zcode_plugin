import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HEADER_PRESETS } from "../src/headers.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function embeddedPresets(source, label) {
  const match = source.match(/const HEADER_PRESETS = (\{[\s\S]*?\n\s*\});/);
  assert.ok(match, `${label} should define inline request-header presets`);
  return Function(`return (${match[1]})`)();
}

function headerHelpers(source, label, endMarker) {
  const start = source.indexOf("const HEADER_PRESETS = {");
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `${label} inline header helpers should be present`);
  const block = source.slice(start, end);
  return Function(`${block}\nreturn { resolveHeaders, ...(typeof safeCustomHeaders === "function" ? { safeCustomHeaders } : {}), ...(typeof authHeaders === "function" ? { authHeaders } : {}) };`)();
}

test("injected request-header presets match the shared preset table", () => {
  assert.deepEqual(embeddedPresets(read("src/features/modelhub/main-handlers.js"), "ModelHub"), HEADER_PRESETS);
  assert.deepEqual(embeddedPresets(read("src/features/zcodeplus/main-handlers.js"), "ZCode+"), HEADER_PRESETS);
});

test("injected request-header helpers preserve protocol defaults and sanitize bad stored headers", () => {
  const modelHubSource = read("src/features/modelhub/main-handlers.js");
  const zcodePlusSource = read("src/features/zcodeplus/main-handlers.js");
  const modelHub = headerHelpers(modelHubSource, "ModelHub", "function httpRequest(");
  const zcodePlus = headerHelpers(zcodePlusSource, "ZCode+", "// ---- 增强模板");
  const probeHeaders = modelHub.authHeaders("anthropic", "test-key", { "anthropic-version": "2024-10-22" }, "none", { "Content-Type": "application/json" });
  assert.equal(probeHeaders["content-type"], "application/json");
  assert.equal(probeHeaders["anthropic-version"], "2024-10-22");
  assert.throws(() => modelHub.authHeaders("anthropic", "test-key", { "Content-Type": "text/plain" }), /managed by the protocol/);
  assert.deepEqual(zcodePlus.resolveHeaders({
    defaults: { "content-type": "application/json" },
    preset: "codex",
    auth: { authorization: "Bearer test-key" },
  }), {
    "content-type": "application/json",
    originator: "codex_cli_rs",
    authorization: "Bearer test-key",
  });
  assert.deepEqual(zcodePlus.safeCustomHeaders({ Host: "evil.example" }), {});
});

test("injected request paths fail closed on redirects and malformed stored headers", () => {
  const providers = read("src/providers/index.mjs");
  const zcodePlus = read("src/features/zcodeplus/main-handlers.js");
  const modelHub = read("src/features/modelhub/main-handlers.js");
  assert.equal((providers.match(/redirect: "error"/g) || []).length, 2, "model sync and vision probe reject redirects");
  assert.match(zcodePlus, /redirect: "error"/);
  assert.match(modelHub, /const nextHeaders = redirect\.origin === u\.origin \? headers : \{\}/);
  assert.match(zcodePlus, /function safeCustomHeaders\(input\)/);
  assert.match(zcodePlus, /headers: safeCustomHeaders\(api\.headers\)/);
  assert.match(zcodePlus, /headers: safeCustomHeaders\(opts\.headers\)/);
});

test("one-click install accepts and wires request-header options", () => {
  const cli = read("bin/zcode-suite.mjs");
  const shell = read("scripts/install.sh");
  const powershell = read("scripts/install.ps1");
  assert.match(cli, /const configureHeaders = opts\.headerPreset !== undefined/);
  assert.match(cli, /if \(configureHeaders\) await cmdHeaders\(opts\)/);
  const installStart = cli.indexOf("async function cmdInstall(opts)");
  const headersApply = cli.indexOf("if (configureHeaders) await cmdHeaders(opts);", installStart);
  const skillDeploy = cli.indexOf("if (!opts.noSkill)", installStart);
  assert.ok(headersApply >= 0 && headersApply < skillDeploy, "header config should run immediately after install");
  assert.match(shell, /node bin\/zcode-suite\.mjs install "\$@"/);
  assert.match(powershell, /\[string\]\$HeaderPreset/);
  assert.match(powershell, /foreach \(\$headerValue in \$Header\)/);
});

test("install rejects invalid or unscoped header preset options before patching", () => {
  const noProvider = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "install", "--header-preset", "codex"], { encoding: "utf8" });
  assert.equal(noProvider.status, 2);
  assert.match(noProvider.stderr, /install 请求头设置需要 --provider/);
  const clearNoProvider = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "install", "--clear-headers"], { encoding: "utf8" });
  assert.equal(clearNoProvider.status, 2);
  assert.match(clearNoProvider.stderr, /install 请求头设置需要 --provider/);
  const missingProviderValue = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "install", "--provider", "--header-preset", "codex"], { encoding: "utf8" });
  assert.equal(missingProviderValue.status, 2);
  assert.match(missingProviderValue.stderr, /--provider requires a value/);
  const badHeader = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "install", "--provider", "test", "--header", "not-valid"], { encoding: "utf8" });
  assert.equal(badHeader.status, 2);
  assert.match(badHeader.stderr, /header must use Name: value syntax/);
  const badPreset = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "install", "--provider", "test", "--header-preset", "unknown"], { encoding: "utf8" });
  assert.equal(badPreset.status, 2);
  assert.match(badPreset.stderr, /unknown request-header preset/);
});

test("CLI rejects missing request-header option values", () => {
  for (const [flag, message] of [["--provider", /--provider requires a value/], ["--header-preset", /--header-preset requires a value/], ["--header", /--header requires a value/]]) {
    const result = spawnSync(process.execPath, [path.join(ROOT, "bin/zcode-suite.mjs"), "headers", "--provider", "test", flag], { encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, message);
  }
});

test("ModelHub refuses to save custom headers without preload validation", () => {
  const ui = read("src/features/modelhub/ui/zcode-model-hub.js");
  assert.match(ui, /typeof api\(\)\.validateHeaders !== "function"/);
  assert.doesNotMatch(ui, /Promise\.resolve\(\{ ok: true, data: parsed \}\)/);
  assert.match(ui, /var MODEL_ADD_RE = \/\^\(添加模型\|新增模型\|add model\|add a model\|new model\)\$\/i/);
});

test("ModelHub injects pull and header buttons only next to add-model, never add-provider", () => {
  const ui = read("src/features/modelhub/ui/zcode-model-hub.js");
  const check = ui.match(/function checkAndInject\(\) \{[\s\S]*?\n  \}/);
  assert.ok(check, "checkAndInject should exist");
  const body = check[0];
  assert.match(body, /if \(MODEL_ADD_RE\.test\(label\)\) \{[\s\S]*ensureButtonNextTo\(hits\[i\]\);[\s\S]*ensureHeaderButtonNextTo\(hits\[i\]\);[\s\S]*\}/);
  assert.match(body, /else \{[\s\S]*removeHeaderButtonsFromTarget\(hits\[i\]\);[\s\S]*removePullButtonFromTarget\(hits\[i\]\);[\s\S]*\}/);
  assert.equal((body.match(/ensureButtonNextTo\(hits\[i\]\);/g) || []).length, 1, "pull button injection belongs only in the add-model branch");
});
