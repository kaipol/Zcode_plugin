import { test } from "node:test";
import assert from "node:assert/strict";
import { parseModelsResponse } from "../src/providers/index.mjs";
import { isolateState } from "./helpers.mjs";
import { backfillReasoningMaps, mergeFetchedModels, syncProvider, listProviders, REASONING_LEVEL_MAP } from "../src/config.mjs";
import { BUILTIN_MODEL_RULES } from "../src/patch/builtin-model-rules.mjs";

isolateState();

function fixtureConfig() {
  return {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [{
          providerId: "magpie",
          providerName: "magpie",
          config: {
            api: { type: "openai-responses", baseUrl: "https://magpie.example/v1" },
            access: { apiKey: "test-key" },
            modelOrder: [],
            personalModelIds: [],
          },
        }],
      },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    },
  };
}

test("model metadata preserves upstream reasoning levels from all common field shapes", () => {
  const parsed = parseModelsResponse("openai", {
    data: [
      { id: "qoder-cn/DeepSeek-4.1-flash", reasoning: true, reasoning_levels: ["max", "low", "medium", "high", "xhigh"] },
      { id: "other/structured", supported_reasoning_levels: [{ effort: "high" }, { effort: "low" }] },
      { id: "other/efforts", supported_reasoning_efforts: ["minimal", "high"] },
      { id: "other/object", reasoning: { levels: ["low", "medium"] } },
      { id: "other/none", supported_parameters: ["tools"] },
    ],
  });
  const byId = Object.fromEntries(parsed.map(m => [m.id, m]));
  assert.deepEqual(byId["qoder-cn/DeepSeek-4.1-flash"].reasoningLevels, ["low", "medium", "high", "xhigh", "max"]);
  assert.deepEqual(byId["other/structured"].reasoningLevels, ["low", "high"]);
  assert.deepEqual(byId["other/efforts"].reasoningLevels, ["minimal", "high"]);
  assert.deepEqual(byId["other/object"].reasoningLevels, ["low", "medium"]);
  assert.equal(byId["other/none"].reasoningLevels, undefined);
});

test("upstream reasoning levels win over the generic model rule for every provider", () => {
  const cfg = fixtureConfig();
  const fetched = [{ id: "qoder-cn/DeepSeek-4.1-flash", reasoningLevels: ["low", "medium", "high", "xhigh", "max"] }];
  mergeFetchedModels(cfg, "magpie", fetched, { selected: ["qoder-cn/DeepSeek-4.1-flash"] });
  const rule = cfg.config.modelConfigRules.providerModelRules.find(r => r.modelId === "qoder-cn/DeepSeek-4.1-flash");
  assert.deepEqual(rule.config.optionSpecs.reasoningLevel.values, ["low", "medium", "high", "xhigh", "max"]);
  assert.equal(rule.config.optionSpecs.reasoningLevel.map, REASONING_LEVEL_MAP);

  const refreshed = [{ id: "qoder-cn/DeepSeek-4.1-flash", reasoningLevels: ["low", "high"] }];
  backfillReasoningMaps(cfg, refreshed);
  assert.deepEqual(rule.config.optionSpecs.reasoningLevel.values, ["low", "high"], "a later pull updates values");
});

test("syncProvider carries upstream reasoning levels into provider model rules", async () => {
  const cfg = fixtureConfig();
  const provider = listProviders(cfg)[0];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      data: [{
        id: "qoder-cn/DeepSeek-4.1-flash",
        reasoning_levels: ["low", "medium", "high", "xhigh", "max"],
        context_length: 1000000,
      }],
    }),
  });
  try {
    const result = await syncProvider(cfg, provider, { dialect: "openai" });
    assert.equal(result.ok, true);
    const rule = cfg.config.modelConfigRules.providerModelRules.find(r => r.modelId === "qoder-cn/DeepSeek-4.1-flash");
    assert.deepEqual(rule.config.optionSpecs.reasoningLevel.values, ["low", "medium", "high", "xhigh", "max"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("DeepSeek 4.1 Flash builtin rules expose the same effort levels", () => {
  const matches = id => BUILTIN_MODEL_RULES.filter(rule => new RegExp(rule.modelMatch).test(id));
  for (const id of ["deepseek-v4.1-flash", "qoder-cn/DeepSeek-4.1-flash"]) {
    assert.deepEqual(matches(id).at(-1).config.optionSpecs.reasoningLevel.values, ["low", "medium", "high", "xhigh", "max"]);
  }
});

test("GPT models receive upstream levels without the generic thinking map", () => {
  const cfg = fixtureConfig();
  mergeFetchedModels(cfg, "magpie", [{ id: "gpt-6.1-sol", reasoningLevels: ["low", "high"] }], { selected: ["gpt-6.1-sol"] });
  const rule = cfg.config.modelConfigRules.providerModelRules.find(r => r.modelId === "gpt-6.1-sol");
  assert.deepEqual(rule.config.optionSpecs.reasoningLevel.values, ["low", "high"]);
  assert.equal(rule.config.optionSpecs.reasoningLevel.map, undefined);
});
