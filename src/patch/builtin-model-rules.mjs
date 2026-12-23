// ZCode builtin intelligent-configuration rules (zcode-builtin.json under the
// app's resources/config/provider/). The app keeps its EFFECTIVE builtin
// config in a per-version runtime cache
// (~/.zcode/v2/runtime/provider/<platform>/<appVersion>/<endpoint>/zcode-builtin.json,
// refreshed hourly + at startup from the zcode endpoint). The cache, the
// bundled resources file and every downloaded server release race by the
// numeric `revision` field — HIGHEST REVISION WINS (selectReleaseCandidate /
// applyRemoteRelease). Two consequences:
//   1. The app restores/replaces the bundled file on updates, and the server
//      publishes new revisions over time (observed: rev 47 official tables
//      without our rules beat our rev 44) — so appending rules alone loses.
//   2. Fix: pin the bundled file's revision above any server release
//      (BUILTIN_REVISION_PIN). The bundled file then always wins the race;
//      the app's own read-merge/synchronizer converges the active cache to it
//      (next start or hourly sync). Existing runtime copies are also patched
//      to migrate the previous 999999 pin down to the requested 9999.
//
// Rule shape mirrors the app's own modelRules: a modelMatch regex over the
// model id plus a PARTIAL config that overlays the catch-all rule (nested
// objects deep-merge, array order = precedence, later rules win). GPT rules
// carry reasoningLevel values only and NO map — GPT endpoints reject the
// thinking-wrapper body a map produces.
//
// Sources refreshed 2026-12-16; the first six rules are legacy compatibility.
//   https://developers.openai.com/api/docs/models/gpt-6.1-sol
//   https://developers.openai.com/api/docs/models/gpt-6-astra
//   https://platform.claude.com/docs/en/models/overview
//   https://platform.minimax.io/docs/compare-models
//   https://help.aliyun.com/zh/model-studio/qwen3-8-omni-flash
//   https://docs.z.ai/guides/llm/glm-5.4
//   https://api-docs.deepseek.com/quick_start/pricing/
// Original compatibility data (2026-11-17, refreshed 2026-11-22):
//   gemini  — Gemini 4 Argon/Neon/Carbon family: 1M unified context, 64K
//             default output, text/image/audio/video/pdf in, thinking
//             low..xhigh (Neon added xhigh)
//   gpt-6   — GPT-6/6.1/6.2 Sol/Luna/Terra/Astra: 1.05M context, 128K output
//             (the API figure; ChatGPT/Codex cap lower), image+pdf in
//   grok    — Grok 4.7 flagship 500K; Grok 4 Fast cost tier 2M
//   qwen4   — Qwen4-Max (GA 2026-11-16): 1M context, native vision,
//             131072 max output (mirrors the qwen3.8 rule shape)
export const BUILTIN_MODEL_RULES = [
  {
    modelMatch: ".*gemini.*",
    config: {
      properties: {
        contextWindow: 1048576,
        inputFormat: {
          supportsImage: true,
          supportsVideo: true,
          supportsAudio: true,
          supportsPdf: true,
        },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh"] },
        maxOutputTokens: { max: 65536 },
      },
    },
  },
  {
    modelMatch: ".*gpt-6\\.[0-9]+.*",
    config: {
      properties: {
        contextWindow: 1050000,
        inputFormat: { supportsImage: true, supportsPdf: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: { reasoningLevel: { values: ["none", "low", "medium", "high", "xhigh", "max"] } },
    },
  },
  {
    modelMatch: ".*gpt-6-(?:sol|luna|terra).*",
    config: {
      properties: {
        contextWindow: 1050000,
        inputFormat: { supportsImage: true, supportsPdf: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: { reasoningLevel: { values: ["none", "low", "medium", "high", "xhigh", "max"] } },
    },
  },
  {
    modelMatch: ".*grok-4\\.7.*",
    config: {
      properties: {
        contextWindow: 500000,
        inputFormat: { supportsImage: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: { reasoningLevel: { values: ["low", "medium", "high", "xhigh"] } },
    },
  },
  {
    modelMatch: ".*grok-4-fast.*",
    config: {
      properties: {
        contextWindow: 2000000,
        inputFormat: { supportsImage: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: { reasoningLevel: { values: ["low", "medium", "high", "xhigh"] } },
    },
  },
  {
    modelMatch: ".*qwen4.*",
    config: {
      properties: {
        contextWindow: 1000000,
        inputFormat: { supportsImage: true, supportsVideo: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "xhigh"] },
        maxOutputTokens: { max: 131072 },
      },
    },
  },
  {
    modelMatch: ".*gpt-6-astra.*",
    config: {
      properties: {
        contextWindow: 1050000,
        inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 128000 },
      },
    },
  },
  {
    modelMatch: ".*gpt-6\\.1-sol.*",
    config: {
      properties: {
        contextWindow: 1050000,
        inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true },
        supportsJsonSchemaOutput: true,
      },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 128000 },
      },
    },
  },
  {
    modelMatch: ".*claude-haiku-5[.-]5.*",
    config: {
      properties: {
        contextWindow: 1000000,
        inputFormat: { supportsImage: true, supportsVideo: false, supportsAudio: false, supportsPdf: true },
      },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 128000 },
      },
    },
  },
  {
    modelMatch: ".*[Mm]ini[Mm]ax-[Mm]4$",
    config: {
      properties: { contextWindow: 1000000, inputFormat: { supportsImage: true, supportsVideo: true } },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 256000 },
      },
    },
  },
  {
    modelMatch: ".*[Mm]ini[Mm]ax-[Mm]3[.-]1-[Ff]lash$",
    config: {
      properties: { contextWindow: 1000000, inputFormat: { supportsImage: true, supportsVideo: true } },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 512000 },
      },
    },
  },
  {
    modelMatch: ".*qwen3\\.8-omni-flash.*",
    config: {
      properties: {
        contextWindow: 1000000,
        inputFormat: { supportsImage: true, supportsVideo: true, supportsAudio: true },
      },
      optionSpecs: { maxOutputTokens: { max: 131072 } },
    },
  },
  {
    modelMatch: ".*glm-5\\.4.*",
    config: {
      properties: { contextWindow: 1000000, inputFormat: { supportsImage: true, supportsVideo: true } },
      optionSpecs: { maxOutputTokens: { max: 128000 } },
    },
  },
  {
    modelMatch: ".*deepseek-v4\\.1-flash.*",
    config: {
      properties: { contextWindow: 1000000, inputFormat: { supportsImage: true } },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 384000 },
      },
    },
  },
  {
    modelMatch: ".*qoder-cn/[Dd]eep[Ss]eek-4\\.1-[Ff]lash.*",
    config: {
      properties: { contextWindow: 1000000, inputFormat: { supportsImage: true } },
      optionSpecs: {
        reasoningLevel: { values: ["low", "medium", "high", "xhigh", "max"] },
        maxOutputTokens: { max: 384000 },
      },
    },
  },
];

import fs from "node:fs";
import path from "node:path";
import { findZcodeInstall, stateDir, home } from "../core/platform.mjs";
import { readEntryText } from "../core/surgical-asar.mjs";
import { atomicWriteBuffer } from "../core/verify.mjs";

// Revisions race numerically. Keep bundled and existing runtime copies on the
// same revision, including installations migrating from the old 999999 pin.
export const BUILTIN_REVISION_PIN = 9999;
const LEGACY_REVISION_PIN = 999999;

function stateFilePath() {
  return path.join(stateDir(), "state.json");
}
function readSuiteState() {
  try {
    const st = JSON.parse(fs.readFileSync(stateFilePath(), "utf8"));
    return st && typeof st === "object" && !Array.isArray(st) ? st : {};
  } catch {
    return {};
  }
}
function writeSuiteState(st) {
  fs.mkdirSync(stateDir(), { recursive: true });
  atomicWriteBuffer(stateFilePath(), Buffer.from(JSON.stringify(st, null, 2), "utf8"));
}

// key-order-insensitive comparison: the app may rewrite the file with a
// different key order, and a false "differs" would churn a rewrite into
// every install run
function sortDeep(v) {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortDeep(v[k])]));
  return v;
}
function deepEqualJSON(a, b) {
  return JSON.stringify(sortDeep(a)) === JSON.stringify(sortDeep(b));
}

function readBuiltin(target) {
  const cfg = JSON.parse(fs.readFileSync(target, "utf8"));
  if (!Array.isArray(cfg?.config?.modelConfigRules?.modelRules))
    throw new Error(`${target}: config.modelConfigRules.modelRules 缺失`);
  return cfg;
}

const LEGACY_MODEL_MATCHES = new Set(BUILTIN_MODEL_RULES.slice(0, 6).map(r => r.modelMatch));
const OWN_MODEL_MATCHES = new Set(BUILTIN_MODEL_RULES.map(r => r.modelMatch));
const RETIRED_MODEL_MATCHES = new Set([".*qoder-cn/deepseek-4\\.1-flash.*"]);
const SUITE_MODEL_MATCHES = new Set([...OWN_MODEL_MATCHES, ...RETIRED_MODEL_MATCHES]);
const isPinned = revision => revision === BUILTIN_REVISION_PIN || revision === LEGACY_REVISION_PIN;
const clone = value => JSON.parse(JSON.stringify(value));

function builtinTargets({ builtinPath, resourcesOverride, runtimeProviderDir } = {}) {
  const disc = builtinPath ? null : findZcodeInstall(resourcesOverride);
  const target = builtinPath || (disc?.kind === "app"
    ? path.join(disc.resourcesDir, "config", "provider", "zcode-builtin.json") : null);
  if (!target || !fs.existsSync(target)) return [];
  const targets = [path.resolve(target)];
  let appVersion;
  if (disc?.kind === "app") {
    try { appVersion = JSON.parse(readEntryText(disc.asarPath, "package.json")).version; } catch {}
  }
  // Explicit builtin files and synthetic archives stay isolated from the user's
  // runtime. Tests can opt into a throwaway provider directory explicitly.
  const runtimeRoot = runtimeProviderDir ?? (appVersion
    ? path.join(home(), ".zcode", "v2", "runtime", "provider") : null);
  if (!runtimeRoot || !fs.existsSync(runtimeRoot)) return targets;
  const dirs = dir => fs.readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name);
  for (const platform of dirs(runtimeRoot)) {
    const platformDir = path.join(runtimeRoot, platform);
    for (const version of dirs(platformDir)) {
      const versionDir = path.join(platformDir, version);
      for (const endpoint of dirs(versionDir)) {
        const cache = path.join(versionDir, endpoint, "zcode-builtin.json");
        if (!fs.existsSync(cache) || fs.lstatSync(cache).isSymbolicLink()) continue;
        // Unrelated old caches may use a different schema or be incomplete.
        // Only current-version and explicitly selected caches must validate.
        if (runtimeProviderDir === undefined && version !== appVersion) {
          let revision;
          try { revision = JSON.parse(fs.readFileSync(cache, "utf8")).revision; } catch { continue; }
          if (!isPinned(revision)) continue;
        }
        readBuiltin(cache);
        targets.push(path.resolve(cache));
      }
    }
  }
  return [...new Set(targets)];
}

function originalRecord(target, cfg, state) {
  let original = cfg;
  if (isPinned(cfg.revision)) {
    try {
      const backup = readBuiltin(target + ".model-rules.bak");
      if (!isPinned(backup.revision)) original = backup;
    } catch {}
  }
  const legacy = isPinned(original.revision);
  return {
    revision: legacy ? (state.builtinRulesOriginalRevision ?? 0) : original.revision,
    modelMatches: [...OWN_MODEL_MATCHES],
    originals: original.config.modelConfigRules.modelRules.flatMap((rule, index) =>
      OWN_MODEL_MATCHES.has(rule.modelMatch) && !(legacy && LEGACY_MODEL_MATCHES.has(rule.modelMatch))
        ? [{ index, rule: clone(rule) }] : []),
  };
}

function writeBuiltin(target, cfg) {
  fs.copyFileSync(target, target + ".model-rules.bak");
  atomicWriteBuffer(target, Buffer.from(JSON.stringify(cfg, null, 2), "utf8"));
  if (!deepEqualJSON(readBuiltin(target), cfg)) throw new Error(`${target}: 智能配置回读校验失败`);
}

// Keep the official catalog and unrelated rules, replace every suite-owned
// match, and append our canonical table last so upstream broad rules cannot
// override it. Repeated installs still inspect the file, including the pin.
export function applyBuiltinModelRules(options = {}) {
  const { dryRun = false } = options;
  const targets = builtinTargets(options);
  if (!targets.length)
    return { ok: true, noop: true, added: 0, updated: 0, note: "未找到 zcode-builtin.json（旧版本应用），跳过智能配置规则。" };
  const state = readSuiteState();
  const records = state.builtinModelRules ||= {};
  const plans = [];
  let added = 0;
  let updated = 0;
  let revisionPinned = false;
  for (const target of targets) {
    const cfg = readBuiltin(target);
    const rules = cfg.config.modelConfigRules.modelRules;
    const kept = rules.filter(rule => !SUITE_MODEL_MATCHES.has(rule?.modelMatch));
    for (const rule of BUILTIN_MODEL_RULES) {
      const matches = rules.filter(existing => existing?.modelMatch === rule.modelMatch);
      if (!matches.length) added++;
      else if (matches.length !== 1 || !deepEqualJSON(matches[0], rule)) updated++;
    }
    const next = [...kept, ...clone(BUILTIN_MODEL_RULES)];
    const pinChanged = cfg.revision !== BUILTIN_REVISION_PIN;
    revisionPinned ||= pinChanged;
    if (deepEqualJSON(rules, next) && !pinChanged) continue;
    // An updater replaced the official file: capture this release's originals,
    // rather than restoring an obsolete revision when the suite is removed.
    if (!records[target] || !isPinned(cfg.revision)) records[target] = originalRecord(target, cfg, state);
    const record = records[target];
    for (const match of SUITE_MODEL_MATCHES) {
      if (record.modelMatches.includes(match)) continue;
      rules.forEach((rule, index) => {
        if (rule?.modelMatch === match) record.originals.push({ index, rule: clone(rule) });
      });
      record.modelMatches.push(match);
    }
    cfg.config.modelConfigRules.modelRules = next;
    cfg.revision = BUILTIN_REVISION_PIN;
    plans.push({ target, cfg });
  }
  if (dryRun) return { ok: true, dryRun: true, noop: !plans.length, added, updated, revisionPinned,
    files: plans.map(p => p.target), note: `预览：更新 ${plans.length} 个智能配置文件，新增 ${added} 条、修订 ${updated} 条规则，revision = ${BUILTIN_REVISION_PIN}。` };
  if (!plans.length)
    return { ok: true, noop: true, added: 0, updated: 0, note: `智能配置规则已是最新（revision = ${BUILTIN_REVISION_PIN}），无需更改。` };
  writeSuiteState(state);
  for (const plan of plans) writeBuiltin(plan.target, plan.cfg);
  return { ok: true, added, updated, revisionPinned, files: plans.map(p => p.target),
    note: `智能配置规则已更新（${plans.length} 个文件，新增 ${added} 条、修订 ${updated} 条，revision = ${BUILTIN_REVISION_PIN}）。` };
}

// Restore replaced official rules and each file's own revision. Remove only
// suite-owned matches, so unrelated upstream additions survive uninstall.
export function removeBuiltinModelRules(options = {}) {
  const { dryRun = false } = options;
  const targets = builtinTargets(options);
  if (!targets.length) return { ok: true, noop: true, removed: 0, note: "未找到 zcode-builtin.json，跳过。" };
  const state = readSuiteState();
  const records = state.builtinModelRules || {};
  const plans = [];
  let removed = 0;
  let revisionRestored = false;
  for (const target of targets) {
    const cfg = readBuiltin(target);
    const stored = records[target];
    if (!stored && !isPinned(cfg.revision)) continue;
    // A new official release superseded the installed patch: never resurrect
    // its previous release's rules or revision.
    if (stored && !isPinned(cfg.revision)) { delete records[target]; continue; }
    const record = stored || originalRecord(target, cfg, state);
    const matches = new Set(record.modelMatches);
    const rules = cfg.config.modelConfigRules.modelRules;
    const kept = rules.filter(rule => !matches.has(rule?.modelMatch) && !SUITE_MODEL_MATCHES.has(rule?.modelMatch));
    removed += rules.length - kept.length;
    for (const entry of [...record.originals].sort((a, b) => a.index - b.index))
      kept.splice(Math.min(entry.index, kept.length), 0, clone(entry.rule));
    revisionRestored ||= cfg.revision !== record.revision;
    cfg.revision = record.revision;
    cfg.config.modelConfigRules.modelRules = kept;
    if (!deepEqualJSON(readBuiltin(target), cfg)) plans.push({ target, cfg });
    delete records[target];
  }
  if (dryRun) return { ok: true, dryRun: true, noop: !plans.length, removed, revisionRestored,
    files: plans.map(p => p.target), note: `预览：清理 ${plans.length} 个智能配置文件、${removed} 条套件规则并恢复原 revision。` };
  for (const plan of plans) writeBuiltin(plan.target, plan.cfg);
  state.builtinModelRules = records;
  if (!Object.keys(records).length) {
    delete state.builtinModelRules;
    delete state.builtinRulesOriginalRevision;
  }
  if (plans.length || !deepEqualJSON(state, readSuiteState())) writeSuiteState(state);
  return { ok: true, noop: !plans.length, removed, revisionRestored, files: plans.map(p => p.target),
    note: plans.length ? `智能配置已清理（${plans.length} 个文件，移除 ${removed} 条套件规则，恢复原 revision）。` : "智能配置规则本就不在位，无需移除。" };
}
