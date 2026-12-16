import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { isolateState, makeFixture } from "./helpers.mjs";
import {
  patchSessionRewindRuntime,
  prepareSessionRewindRuntime,
  commitSessionRewindRuntime,
} from "../src/patch/session-rewind-runtime.mjs";

const SOURCE = 'function run(e,n){let p=n?.intent?.inputSyntax==="resolved"&&n.intent.kind==="sendText",h=p?null:compact(e),_=p?null:rewind(e);return _===null?"model":_.action}';
const OPTIONS = { intent: { inputSyntax: "resolved", kind: "sendText" } };
const COMMAND = "/rewind cascade conversation msg_test-123";

function runner(source) {
  return vm.runInNewContext(`${source};run`, {
    compact: () => null,
    rewind: (text) => text.trim() === "/fork" ? { action: "fork" } :
      text.trim().startsWith("/rewind cascade conversation ") ? { action: "cascade-message" } : null,
  });
}

test("resolved desktop input actually reaches native conversation rewind", () => {
  assert.equal(runner(SOURCE)(COMMAND, OPTIONS), "model", "reproduces the literal sendText regression");
  const patched = runner(patchSessionRewindRuntime(SOURCE));
  assert.equal(patched(COMMAND, OPTIONS), "cascade-message");
  assert.equal(patched(`  ${COMMAND}\n`, OPTIONS), "cascade-message");
  assert.equal(patched("/fork", OPTIONS), "fork");
});

test("other resolved text keeps the original parser guard", () => {
  const patched = runner(patchSessionRewindRuntime(SOURCE));
  for (const text of ["ordinary prompt", `explain ${COMMAND}`, `${COMMAND}\ncontinue`,
    "/rewind latest", "/rewind cascade both msg_test-123", "/fork checkpoint_123", "/compact"]) {
    assert.equal(patched(text, OPTIONS), "model", text);
  }
});

test("runtime patch is idempotent and removal preserves unrelated edits", () => {
  const patched = patchSessionRewindRuntime(SOURCE);
  assert.equal(patchSessionRewindRuntime(patched), patched);
  assert.equal(patchSessionRewindRuntime(`${patched}\n// later edit`, false), `${SOURCE}\n// later edit`);
  assert.throws(() => patchSessionRewindRuntime(`${SOURCE};${SOURCE}`), /唯一/);
  assert.throws(() => patchSessionRewindRuntime("/* __ZCODE_SESSION_REWIND_RUNTIME_V1__ */"), /标记不完整/);
});

const tmpRoot = isolateState();
const fx = makeFixture(tmpRoot);
const runtimeDir = path.join(fx.resourcesDir, "glm");
fs.mkdirSync(runtimeDir);
const runtimeFile = path.join(runtimeDir, "zcode.cjs");
fs.writeFileSync(runtimeFile, SOURCE);
const { install, removeFeature, restore } = await import("../src/patch/apply.mjs");
const notRunning = () => false;

test("archive commit failure restores the original runtime", () => {
  const plan = prepareSessionRewindRuntime(fx.resourcesDir, true);
  assert.throws(() => commitSessionRewindRuntime(plan, () => { throw new Error("archive failed"); }), /archive failed/);
  assert.equal(fs.readFileSync(runtimeFile, "utf8"), SOURCE);
});

test("install repairs runtime drift, and remove/restore undo only this patch", async () => {
  const opts = { resourcesOverride: fx.resourcesDir, _isRunning: notRunning };
  await install(opts);
  const patched = fs.readFileSync(runtimeFile, "utf8");
  assert.equal(runner(patched)(COMMAND, OPTIONS), "cascade-message");
  assert.equal((await install(opts)).noop, true);

  fs.writeFileSync(runtimeFile, SOURCE);
  assert.notEqual((await install(opts)).noop, true, "archive no-op must not hide a restored runtime");
  assert.equal(fs.readFileSync(runtimeFile, "utf8"), patched);

  fs.appendFileSync(runtimeFile, "\n// unrelated edit");
  await removeFeature({ ...opts, only: "sessionrewind" });
  assert.equal(fs.readFileSync(runtimeFile, "utf8"), `${SOURCE}\n// unrelated edit`);
  await install({ ...opts, only: "sessionrewind" });
  await restore(opts);
  assert.equal(fs.readFileSync(runtimeFile, "utf8"), `${SOURCE}\n// unrelated edit`);
});
