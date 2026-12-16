// Model-switch marker clearing: rewinds keep timeline_event/model_change
// markers on the branch and the runtime has no row-delete command, so the UI
// hides the markers it captured at rewind time (per session, persisted) and
// offers a restore. The logic is DOM-driven — it can only be exercised for
// real in the app — so this test evaluates the payload's marker section against
// a fake DOM and asserts the capture -> hide -> sweep -> restore contract.
import { test } from "node:test";
import assert from "node:assert/strict";
import { payloadText } from "../src/features/payloads.mjs";

const MARKER_SEL = '[data-row-kind="timelineMarker"][data-marker-type="modelChange"]';
const HIDDEN_ATTR = "data-sr-marker-hidden";
const START_ANCHOR = "// ---- 「模型已切换」标记清除";
const END_ANCHOR = "// ---- 会话窗口内的模态面板 ----";

function loadMarkerSection() {
  const src = payloadText("sessionrewind/ui/zcode-session-rewind.js");
  const start = src.indexOf(START_ANCHOR);
  const end = src.indexOf(END_ANCHOR);
  assert.ok(start >= 0 && end > start, "marker-clearing section anchors must exist in the payload");
  return src.slice(start, end);
}

function makeHarness() {
  const store = new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  class El {
    constructor(text) { this.textContent = text; this.attrs = new Map(); }
    getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
    setAttribute(n, v) { this.attrs.set(n, String(v)); }
    removeAttribute(n) { this.attrs.delete(n); }
    get hidden() { return this.attrs.get(HIDDEN_ATTR) === "1"; }
  }
  const all = [];
  const makeEl = (t) => { const el = new El(t); all.push(el); return el; };
  const pane = { rows: [], querySelectorAll: (sel) => (sel === MARKER_SEL ? pane.rows : []) };
  const documentMock = {
    querySelectorAll: (sel) => (sel === `[${HIDDEN_ATTR}="1"]` ? all.filter((el) => el.hidden) : []),
  };
  const state = { disposed: false, sessionId: "sess_test" };
  const constants = `
    const MARKER_SELECTOR = ${JSON.stringify(MARKER_SEL)};
    const MARKER_HIDDEN_ATTR = ${JSON.stringify(HIDDEN_ATTR)};
    const MARKER_STORE_KEY = "zcode-sr-clear-markers-v1";
    const MARKER_SIG_LIMIT = 300;
    const MARKER_SESSION_LIMIT = 8;
  `;
  const factory = new Function(
    "localStorage", "document", "findSessionPane", "currentSessionId", "getDisposed",
    constants + loadMarkerSection().replace(/if \(disposed\) return;/g, "if (getDisposed()) return;") +
      "\nreturn { sigMatchesRowText, captureMarkerSigs, mergeMarkerSigs, countStoredSigs," +
      " applyMarkerHiding, restoreMarkers, sweepModelMarkers, markerPref, setMarkerPref };",
  );
  const api = factory(localStorage, documentMock, () => pane, () => state.sessionId, () => state.disposed);
  return { api, store, pane, makeEl, state };
}

test("capture, hide, re-hide after re-render, and restore", () => {
  const { api, store, pane, makeEl } = makeHarness();
  const a = makeEl("模型已切换 hyb-codex/glm-5.3-flash → test2/claude-opus-5-5");
  const b = makeEl("模型已切换 test2/claude-opus-5-5 → clawhud/glm-5.3-flash-search:free");
  pane.rows = [a, b];

  const sigs = api.captureMarkerSigs();
  assert.equal(sigs.length, 2, "every rendered marker is captured");
  assert.equal(sigs[0].r, "test2/claude-opus-5-5", "signature splits on the arrow");
  assert.equal(api.markerPref(), true, "clearing defaults to on");

  api.mergeMarkerSigs("sess_test", sigs);
  assert.equal(api.countStoredSigs("sess_test"), 2, "signatures persist per session");
  const persisted = JSON.parse(store.get("zcode-sr-clear-markers-v1"));
  assert.equal(persisted.v, 1);
  assert.ok(persisted.sessions.sess_test.sigs.length === 2);

  assert.equal(api.applyMarkerHiding("sess_test"), 2);
  assert.ok(a.hidden && b.hidden);
  assert.equal(api.applyMarkerHiding("sess_test"), 0, "re-applying hides nothing new");

  // a React re-render replaces the row: the sweeper must hide the new node
  const rerendered = makeEl("模型已切换 hyb-codex/glm-5.3-flash → test2/claude-opus-5-5");
  pane.rows = [rerendered];
  api.sweepModelMarkers();
  assert.ok(rerendered.hidden, "sweeper re-hides markers after re-render");

  assert.equal(api.restoreMarkers("sess_test"), 2);
  assert.equal(api.countStoredSigs("sess_test"), 0);
  assert.ok(!rerendered.hidden && !a.hidden && !b.hidden, "restore unhides every marker");
  assert.equal(JSON.parse(store.get("zcode-sr-clear-markers-v1")).pref, true, "restore keeps the preference");
});

test("matching tolerates wording drift and never touches other switches", () => {
  const { api, pane, makeEl } = makeHarness();
  const a = makeEl("模型已切换 hyb-codex/glm-5.3-flash → test2/claude-opus-5-5");
  pane.rows = [a];
  const [sig] = api.captureMarkerSigs();
  api.mergeMarkerSigs("sess_test", [sig]);

  assert.ok(api.sigMatchesRowText(sig, "Model switched hyb-codex/glm-5.3-flash → test2/claude-opus-5-5"),
    "a localized prefix still matches via the model keywords");
  assert.ok(!api.sigMatchesRowText(sig, "模型已切换 zzz/one → zzz/two"), "other switches are untouched");
  assert.ok(!api.sigMatchesRowText(sig, "模型已切换 hyb-codex/glm-5.3-flash"), "an arrow-less notice is not a marker");
});

test("without stored signatures nothing is hidden, and a disposed runtime stops sweeping", () => {
  const { api, pane, makeEl, state } = makeHarness();
  const a = makeEl("模型已切换 hyb-codex/glm-5.3-flash → test2/claude-opus-5-5");
  pane.rows = [a];
  api.sweepModelMarkers();
  assert.ok(!a.hidden, "no stored signatures means no hiding");

  api.setMarkerPref(false);
  assert.equal(api.markerPref(), false, "preference can be turned off and persists");

  const sigs = api.captureMarkerSigs();
  api.mergeMarkerSigs("sess_test", sigs);
  state.disposed = true;
  api.sweepModelMarkers();
  assert.ok(!a.hidden, "a disposed runtime no longer hides rows");
});
