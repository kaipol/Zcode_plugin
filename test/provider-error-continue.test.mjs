import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createStopHookOutput, isRetryableProviderError } from "../plugins/provider-error-continue/scripts/continue-on-provider-error.mjs";

describe("provider-error continuation hook", () => {
  it("uses ZCode's native continuation output after a retryable provider status", () => {
    const result = createStopHookOutput({
      hook_event_name: "Stop",
      stop_hook_active: false,
      last_assistant_message: "API Error: 503",
    });

    assert.equal(result?.continue, true);
    assert.equal(result?.hookSpecificOutput.hookEventName, "Stop");
    assert.equal(typeof result?.hookSpecificOutput.additionalContext, "string");
    assert.equal("decision" in (result?.hookSpecificOutput ?? {}), false);
  });

  it("continues after ZCode structured retryable network failures", () => {
    const message = "Turn execution failed\nprovider=new-provider-2 provider_code=ECONNRESET model=gpt-6.2-sol request=65cd0c19-bff2-4271-b7ac-5eadb8437601 reason=network_error retryable=true";
    const result = createStopHookOutput({
      hook_event_name: "Stop",
      last_assistant_message: message,
    });

    assert.equal(isRetryableProviderError(message), true);
    assert.equal(result?.continue, true);
  });

  it("does not continue after a structured error marked non-retryable", () => {
    const message = "Turn execution failed\nprovider=new-provider-2 provider_code=ECONNRESET model=gpt-6.2-sol request=abc reason=network_error retryable=false";
    assert.equal(isRetryableProviderError(message), false);
  });

  it("continues after provider network failures, not bare socket codes", () => {
    assert.equal(isRetryableProviderError("Provider request failed: ECONNRESET"), true);
    assert.equal(isRetryableProviderError("API request timed out while contacting the service"), true);
    assert.equal(isRetryableProviderError("ECONNRESET"), false);
  });

  it("recognizes API status-only and rate-limit failures without matching generic advice", () => {
    assert.equal(isRetryableProviderError("API Error: 503"), true);
    assert.equal(isRetryableProviderError("rate limit exceeded"), true);
    assert.equal(isRetryableProviderError("HTTP 503"), false);
    assert.equal(isRetryableProviderError("What is a rate limit?"), false);
    assert.equal(isRetryableProviderError("Please retry later."), false);
  });

  it("does not continue for non-retryable statuses", () => {
    assert.equal(isRetryableProviderError("API Error: HTTP 400 Bad Request"), false);
    assert.equal(isRetryableProviderError("Provider error: status code 401"), false);
  });

  it("does not continue for permanent quota or credential errors", () => {
    assert.equal(isRetryableProviderError("HTTP 429 insufficient_quota"), false);
    assert.equal(isRetryableProviderError("Invalid API key"), false);
  });

  it("does not reenter a Stop hook continuation", () => {
    for (const active of [{ stop_hook_active: true }, { stopHookActive: true }]) {
      assert.equal(createStopHookOutput({
        hook_event_name: "Stop", last_assistant_message: "API Error: 503", ...active,
      }), null);
    }
  });

  it("ignores ordinary completions and non-Stop events", () => {
    assert.equal(createStopHookOutput({ last_assistant_message: "Here is the answer." }), null);
    assert.equal(createStopHookOutput({ hook_event_name: "UserPromptSubmit", response: "HTTP 503" }), null);
    assert.equal(createStopHookOutput(null), null);
  });
});
