import { test } from "node:test";
import assert from "node:assert/strict";
import { payloadText } from "../src/features/payloads.mjs";

const source = payloadText("sessionrewind/ui/zcode-session-rewind.js");
const start = source.indexOf("  async function rewindConversation(sessionId, messageId) {");
const end = source.indexOf("\n\n  function escapeHtml(s) {", start);
assert.ok(start >= 0 && end > start);

function makeRewind({ after, currentSessionId = () => "sess_test" } = {}) {
  const before = { session: { branchGeneration: 2 }, turns: [{ messageId: "msg_test", visible: true }] };
  let reads = 0, now = 0;
  const commands = [];
  const request = async () => reads++ === 0 ? before : typeof after === "function" ? after(reads) : after ?? before;
  const rewind = new Function("clientRequest", "currentSessionId", "runSlashCommand", "Date", "setTimeout", "disposed",
    `${source.slice(start, end)};return rewindConversation;`)(request, currentSessionId,
    async (command) => { commands.push(command); }, { now: () => now },
    (callback, delay) => { now += delay; queueMicrotask(callback); }, false);
  return { rewind, commands };
}

function applied({ generation = 3, target = "msg_test", visible = false } = {}) {
  return { session: { branchGeneration: generation, targetMessageId: target }, turns: [{ messageId: "msg_test", visible }] };
}

test("sending text without a committed rewind is rejected", async () => {
  const { rewind, commands } = makeRewind();
  await assert.rejects(rewind("sess_test", "msg_test"), /未确认实际回退/);
  assert.deepEqual(commands, ["/rewind cascade conversation msg_test"]);
});

test("only a new branch with this target hidden confirms rewind", async () => {
  for (const after of [applied({ generation: 2 }), applied({ target: "msg_other" }), applied({ visible: true })]) {
    await assert.rejects(makeRewind({ after }).rewind("sess_test", "msg_test"), /未确认实际回退/);
  }
  await makeRewind({ after: (reads) => reads < 3 ? applied({ generation: 2 }) : applied() }).rewind("sess_test", "msg_test");
});

test("switching panes or selecting a hidden target never sends the control", async () => {
  const switched = makeRewind({ currentSessionId: () => "sess_other" });
  await assert.rejects(switched.rewind("sess_test", "msg_test"), /会话已切换/);
  assert.deepEqual(switched.commands, []);
  const missing = makeRewind();
  await assert.rejects(missing.rewind("sess_test", "msg_missing"), /已不在当前分支/);
  assert.deepEqual(missing.commands, []);
});
