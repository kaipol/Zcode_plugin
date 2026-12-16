// Two providers may share one baseUrl with different API keys. Saving a pull
// must write into the provider whose key matches the form, not always the
// first URL match (reported: "总会附加到最先保存的供应商").
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const src = fs.readFileSync(ROOT + "src/features/modelhub/ui/zcode-model-hub.js", "utf8");

// slice the provider lookup helpers out of the renderer payload
function slice(name) {
  const m = new RegExp("\\n  function " + name + "\\s*\\(").exec(src);
  assert.ok(m, `function ${name} not found`);
  const bodyStart = src.indexOf("{", m.index);
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (!depth) return src.slice(m.index + 1, i + 1);
    }
  }
  throw new Error("unbalanced");
}
const factory = new Function(
  ["normalizeUrlKey", "providerRulesOf", "hasLatestProviderRules", "legacyProvidersOf", "legacyBaseUrl", "legacyApiKey", "ruleBaseUrl", "ruleApiKey", "resolveProviderHit"]
    .map((n) => slice(n)).join("\n") +
    "\nreturn { resolveProviderHit: resolveProviderHit };",
);

const cfg = () => ({
  config: {
    providerConfigRules: {
      providerRules: [
        {
          providerId: "prov-first",
          providerName: "First",
          config: { api: { type: "openai-chat-completions", baseUrl: "https://api.x.cyou/v1" }, access: { apiKey: "sk-AAA" } },
        },
        {
          providerId: "prov-second",
          providerName: "Second",
          config: { api: { type: "openai-chat-completions", baseUrl: "https://api.x.cyou/v1" }, access: { apiKey: "sk-BBB" } },
        },
      ],
    },
  },
});

test("same url, different keys: the form key selects the right provider", () => {
  const { resolveProviderHit } = factory();
  const hit = resolveProviderHit(cfg(), "https://api.x.cyou/v1", [], "sk-BBB");
  assert.equal(hit.rule.providerId, "prov-second");
  const hit2 = resolveProviderHit(cfg(), "https://api.x.cyou/v1/", [], "sk-AAA");
  assert.equal(hit2.rule.providerId, "prov-first", "trailing slash normalized");
});

test("missing, unknown, or duplicate keys reject an ambiguous url match", () => {
  const { resolveProviderHit } = factory();
  for (const key of ["", "sk-NEW-UNSAVED", undefined]) {
    assert.throws(() => resolveProviderHit(cfg(), "https://api.x.cyou/v1", [], key), /无法唯一匹配/);
  }
  const c = cfg();
  c.config.providerConfigRules.providerRules[1].config.access.apiKey = "sk-AAA";
  assert.throws(() => resolveProviderHit(c, "https://api.x.cyou/v1", [], "sk-AAA"), /无法唯一匹配/);
});

test("template and legacy url collisions require a unique matching key", () => {
  const { resolveProviderHit } = factory();
  const c = cfg();
  for (const rule of c.config.providerConfigRules.providerRules) {
    delete rule.config.api.baseUrl;
    rule.templateId = "shared";
  }
  const templates = [{ templateId: "shared", baseUrl: "https://api.x.cyou/v1" }];
  assert.equal(resolveProviderHit(c, "https://api.x.cyou/v1", templates, "sk-BBB").rule.providerId, "prov-second");
  assert.throws(() => resolveProviderHit(c, "https://api.x.cyou/v1", templates, "sk-UNKNOWN"), /无法唯一匹配/);
  const legacy = { provider: {
    first: { options: { baseURL: "https://legacy.example/v1", apiKey: "sk-A" } },
    second: { options: { baseURL: "https://legacy.example/v1", apiKey: "sk-B" } },
  } };
  assert.equal(resolveProviderHit(legacy, "https://legacy.example/v1", [], "sk-B").key, "second");
  assert.throws(() => resolveProviderHit(legacy, "https://legacy.example/v1", [], ""), /无法唯一匹配/);
});

test("legacy config providers resolve for request-header editing", () => {
  const { resolveProviderHit } = factory();
  const cfg = {
    provider: {
      legacy: { name: "Legacy", options: { baseURL: "https://legacy.example/v1", apiKey: "sk-LEGACY", headers: { "x-client": "old" } } },
    },
  };
  const hit = resolveProviderHit(cfg, "https://legacy.example/v1/", [], "sk-LEGACY");
  assert.equal(hit.format, "legacy");
  assert.equal(hit.key, "legacy");
  assert.equal(hit.p.name, "Legacy");
});

test("distinct urls still resolve directly", () => {
  const { resolveProviderHit } = factory();
  const c = cfg();
  c.config.providerConfigRules.providerRules.push({
    providerId: "prov-other",
    config: { api: { type: "openai-chat-completions", baseUrl: "https://other.example/v1" }, access: { apiKey: "sk-C" } },
  });
  assert.equal(resolveProviderHit(c, "https://other.example/v1", [], "sk-C").rule.providerId, "prov-other");
});
