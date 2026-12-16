import { test } from "node:test";
import assert from "node:assert/strict";
import { payloadText } from "../src/features/payloads.mjs";

const UI_PATH = "sessionrewind/ui/zcode-session-rewind.js";
const START = "  async function runSlashCommand(command) {";
const END = "\n\n  function escapeHtml(s) {";

function makeRunner({ generating = () => false, sendButton = false } = {}) {
  const src = payloadText(UI_PATH);
  const start = src.indexOf(START);
  const end = src.indexOf(END, start);
  assert.ok(start >= 0 && end > start, "command sender anchors must exist");
  const input = { value: "", isConnected: true, focus() {} };
  const calls = [];
  const button = sendButton ? { stop: false, click() { input.value = ""; } } : null;
  const clientRequest = async (type, extra) => {
    calls.push({ type, extra });
    if (type === "insertText") input.value = extra.text;
    return { ok: true };
  };
  const waitUntil = async (check) => !!check();
  const isStopButton = (el) => !!el.stop;
  const sender = new Function(
    "isGenerating", "findComposerInput", "readText", "clientRequest", "waitUntil",
    "findSendButton", "isStopButton",
    `${src.slice(start, end)}; return runSlashCommand;`,
  )(generating, () => input, (el) => el.value, clientRequest, waitUntil, () => button, isStopButton);
  return { sender, input, calls };
}

test("does not write a rewind command while the session is already generating", async () => {
  const { sender, calls } = makeRunner({ generating: () => true });
  await assert.rejects(sender("/rewind cascade conversation msg"), /正在生成中.*不会排队/);
  assert.deepEqual(calls, [], "a busy session is rejected before changing the composer");
});

test("does not submit if generation starts after the command is inserted", async () => {
  let checks = 0;
  const { sender, input, calls } = makeRunner({ generating: () => ++checks > 1 });
  await assert.rejects(sender("/rewind cascade conversation msg"), /仍在输入框中/);
  assert.deepEqual(calls.map((call) => call.type), ["insertText"]);
  assert.equal(input.value, "/rewind cascade conversation msg", "failed send leaves the draft visible");
});

test("sends through the idle send button and never falls back to queued Enter", async () => {
  const { sender, input, calls } = makeRunner({ sendButton: true });
  await sender("/fork");
  assert.equal(input.value, "");
  assert.deepEqual(calls.map((call) => call.type), ["insertText"]);
});

test("leaves an unsent command visible when no send button is available", async () => {
  const { sender, input, calls } = makeRunner();
  await assert.rejects(sender("/fork"), /命令仍在输入框中/);
  assert.equal(input.value, "/fork");
  assert.deepEqual(calls.map((call) => call.type), ["insertText"]);
});

test("the main-process bridge no longer exposes a trusted Enter queue path", () => {
  const main = payloadText("sessionrewind/main-handlers.js");
  assert.ok(!main.includes("function submitTrusted"));
  assert.ok(!main.includes('msg.type === "submit"'));
});
