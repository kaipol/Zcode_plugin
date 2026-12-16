import { test } from "node:test";
import assert from "node:assert/strict";
import { isolateState } from "./helpers.mjs";
import { listProviders, setProviderHeaders, syncProvider } from "../src/config.mjs";

isolateState();

function configFixture() {
  return {
    schemaVersion: 1,
    config: {
      providerConfigRules: {
        providerRules: [{
          providerId: "provider-1",
          providerName: "Test Provider",
          config: {
            api: { type: "openai-chat-completions", baseUrl: "https://api.example.test/v1" },
            access: { apiKey: "test-key" },
            modelOrder: [],
            personalModelIds: [],
          },
        }],
      },
    },
  };
}

test("provider headers are stored in api.headers without changing strict root keys", () => {
  const cfg = configFixture();
  setProviderHeaders(cfg, "provider-1", { Originator: "codex_cli_rs", "X-Client": "zcode" });
  const rule = cfg.config.providerConfigRules.providerRules[0];
  assert.deepEqual(rule.config.api.headers, { originator: "codex_cli_rs", "x-client": "zcode" });
  assert.deepEqual(Object.keys(cfg).sort(), ["config", "schemaVersion"]);
  assert.equal(rule.config.api.baseUrl, "https://api.example.test/v1");
  assert.equal(rule.config.access.apiKey, "test-key");
  assert.deepEqual(listProviders(cfg)[0].headers, rule.config.api.headers);
  setProviderHeaders(cfg, "provider-1", {});
  assert.equal(Object.hasOwn(rule.config.api, "headers"), false);
});

test("model sync sends the preset and provider custom headers with managed auth", async () => {
  const cfg = configFixture();
  setProviderHeaders(cfg, "provider-1", { Originator: "stored-agent", "X-Trace": "trace-1" });
  const provider = listProviders(cfg)[0];
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, headers: options.headers, redirect: options.redirect };
    return { ok: true, json: async () => ({ data: [{ id: "model-1" }] }) };
  };
  try {
    const result = await syncProvider(cfg, provider, { dialect: "openai", headerPreset: "codex" });
    assert.equal(result.ok, true);
    assert.equal(request.headers.originator, "stored-agent");
    assert.equal(request.headers["x-trace"], "trace-1");
    assert.equal(request.headers.authorization, "Bearer test-key");
    assert.equal(request.redirect, "error", "custom headers must not follow automatic cross-origin redirects");
    assert.equal(new URL(request.url).pathname, "/v1/models");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
