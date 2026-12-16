import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HEADER_PRESETS,
  normalizeHeaderPreset,
  normalizeHeaders,
  parseHeaderSpec,
  resolveHeaders,
} from "../src/headers.mjs";
import { authHeaders } from "../src/providers/index.mjs";

test("agent request-header presets are available and aliases normalize", () => {
  assert.deepEqual(HEADER_PRESETS.codex, { originator: "codex_cli_rs" });
  assert.deepEqual(HEADER_PRESETS["claude-code"], { "user-agent": "claude-code" });
  assert.equal(normalizeHeaderPreset("Codex-CLI"), "codex");
  assert.equal(normalizeHeaderPreset("claude_code"), "claude-code");
});

test("header precedence is defaults, preset, custom, then managed auth", () => {
  assert.deepEqual(resolveHeaders({
    defaults: { Accept: "application/json", "x-tag": "default" },
    preset: "codex",
    custom: { "X-Tag": "custom", originator: "custom-agent" },
    auth: { Authorization: "Bearer live-key" },
  }), {
    accept: "application/json",
    "x-tag": "custom",
    originator: "custom-agent",
    authorization: "Bearer live-key",
  });
});

test("normalization is case-insensitive and CLI header specs parse", () => {
  assert.deepEqual(normalizeHeaders({ "X-Trace": "on", "x-TRACE": "off" }), { "x-trace": "off" });
  assert.deepEqual(parseHeaderSpec("X-Client: zcode"), { "x-client": "zcode" });
  assert.deepEqual(parseHeaderSpec("x-client=zcode"), { "x-client": "zcode" });
});

test("protocol content type stays managed while Anthropic version remains configurable", () => {
  const headers = authHeaders("anthropic", "test-key", { "anthropic-version": "2024-10-22" }, "none", { "Content-Type": "application/json" });
  assert.equal(headers["content-type"], "application/json");
  assert.equal(headers["anthropic-version"], "2024-10-22");
  assert.equal(headers.authorization, "Bearer test-key");
  assert.throws(() => authHeaders("openai", "test-key", { "Content-Type": "text/plain" }), /managed by the protocol/);
});

test("invalid, forbidden, auth-managed and control-character headers are rejected", () => {
  for (const headers of [
    { "bad header": "x" },
    { Host: "example.com" },
    { "Content-Length": "3" },
    { "Content-Type": "text/plain" },
    { AUTHORIZATION: "Bearer user-key" },
    { "X-Api-Key": "user-key" },
    { "x-test": "a\r\nb" },
    { "x-test": "a\u0000b" },
    { "x-test": { nested: true } },
  ]) assert.throws(() => normalizeHeaders(headers));
  assert.throws(() => parseHeaderSpec("missing-separator"));
  assert.throws(() => normalizeHeaderPreset("unknown-agent"));
});

test("custom auth headers are rejected before managed credentials are applied", () => {
  assert.throws(() => resolveHeaders({
    defaults: { "content-type": "application/json" },
    custom: { Authorization: "Bearer spoofed" },
    auth: { authorization: "Bearer actual" },
  }), /managed by the provider/);
  assert.deepEqual(resolveHeaders({
    defaults: { "content-type": "application/json" },
    auth: { authorization: "Bearer actual" },
  }), {
    "content-type": "application/json",
    authorization: "Bearer actual",
  });
});
