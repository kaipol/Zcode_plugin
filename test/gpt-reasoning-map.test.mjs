// GPT models never receive the plugin's generic reasoning map: the backfill
// and the pull flow skip them outright, and readConfig strips a previously
// written plugin map from GPT rules (only the exact plugin text — maps from
// ZCode, another tool or the user survive).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateState } from "./helpers.mjs";
import { backfillReasoningMaps, mergeFetchedModels, readConfig, REASONING_LEVEL_MAP } from "../src/config.mjs";

isolateState();

function fixtureConfig(modelOrder, extraRules = []) {
  return {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [{
          providerId: "np",
          providerName: "N",
          config: {
            api: { type: "openai-chat-completions", baseUrl: "https://x/v1" },
            access: { apiKey: "k" },
            modelOrder: [...modelOrder],
            personalModelIds: [...modelOrder],
          },
        }],
      },
      modelConfigRules: { providerModelRules: [...extraRules], manualProviderModelRules: [] },
    },
  };
}

function ruleOf(cfg, modelId) {
  return cfg.config.modelConfigRules.providerModelRules.find(
    r => String(r?.providerId) === "np" && String(r?.modelId) === modelId,
  );
}

function mapOf(cfg, modelId) {
  return ruleOf(cfg, modelId)?.config?.optionSpecs?.reasoningLevel?.map ?? null;
}

test("backfill writes the reasoning map for other models but never for GPT", () => {
  const cfg = fixtureConfig(["gpt-6.1-sol", "glm-5.3-flash"]);
  const res = backfillReasoningMaps(cfg);
  assert.equal(res.changed, 1);
  assert.equal(mapOf(cfg, "gpt-6.1-sol"), null);
  assert.equal(ruleOf(cfg, "gpt-6.1-sol"), undefined);
  assert.match(mapOf(cfg, "glm-5.3-flash"), /reasoning_effort/);
});

test("the pull flow adds GPT models without a reasoning map", () => {
  const cfg = fixtureConfig(["old-model"]);
  mergeFetchedModels(cfg, "np", [{ id: "gpt-6.1-sol" }, { id: "glm-5.3-flash" }], {
    selected: ["gpt-6.1-sol", "glm-5.3-flash"],
  });
  assert.equal(mapOf(cfg, "gpt-6.1-sol"), null);
  assert.match(mapOf(cfg, "glm-5.3-flash"), /reasoning_effort/);
});

test("readConfig strips only the plugin-written map from GPT rules and persists", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-gpt-mig-"));
  const cfgPath = path.join(dir, "provider_config.json");
  const userMap = '{ "reasoning_effort": reasoningLevel }';
  const cfg = fixtureConfig(["gpt-6.1-sol", "glm-5.3-flash"], [
    // legacy: plugin-written map on a GPT rule (CRLF on purpose — the strip
    // compares whitespace-normalized text)
    { providerId: "np", modelId: "gpt-6.1-sol", config: { enabled: true, optionSpecs: { reasoningLevel: { map: REASONING_LEVEL_MAP.replace(/\n/g, "\r\n") } } } },
    // user-tuned GPT rule: a different map must survive
    { providerId: "np", modelId: "gpt-6.2-sol", config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["low"], map: userMap } } } },
    // values-only GPT rule: no map, nothing to strip
    { providerId: "np", modelId: "gpt-5.6", config: { enabled: true, optionSpecs: { reasoningLevel: { values: ["none"] } } } },
    // non-GPT rule: the plugin map stays
    { providerId: "np", modelId: "glm-5.3-flash", config: { enabled: true, optionSpecs: { reasoningLevel: { map: REASONING_LEVEL_MAP } } } },
  ]);
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const out = readConfig(cfgPath);
  assert.equal(mapOf(out, "gpt-6.1-sol"), null);
  // a values-less GPT rule loses the empty reasoningLevel/optionSpecs keys
  const stripped = ruleOf(out, "gpt-6.1-sol");
  assert.deepEqual(stripped.config, { enabled: true });
  assert.equal(mapOf(out, "gpt-6.2-sol"), userMap);
  assert.deepEqual(ruleOf(out, "gpt-5.6").config.optionSpecs.reasoningLevel, { values: ["none"] });
  assert.equal(mapOf(out, "glm-5.3-flash"), REASONING_LEVEL_MAP);

  // persisted so the app picks it up on its next read
  const reread = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  assert.equal(mapOf(reread, "gpt-6.1-sol"), null);
  assert.equal(mapOf(reread, "gpt-6.2-sol"), userMap);
  assert.equal(mapOf(reread, "glm-5.3-flash"), REASONING_LEVEL_MAP);

  fs.rmSync(dir, { recursive: true, force: true });
});
