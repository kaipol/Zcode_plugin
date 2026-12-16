// Composer button placement. Both runtimes inject a button into the same
// composer toolbar and re-assert placement on every poll (the toolbar is React
// managed, so an injected node can be dropped or re-parented at any re-render).
// The old code re-resolved a testid anchor that only exists for some models and
// fell back to "before the last button of some ancestor", which is why the
// buttons showed up in random spots. Placement is now container + slot based;
// that contract is DOM-driven, so this test evaluates the shared slot section
// against a fake container and asserts order, idempotence and self-healing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { payloadText } from "../src/features/payloads.mjs";

const REWIND_PAYLOAD = "sessionrewind/ui/zcode-session-rewind.js";
const ENHANCE_PAYLOAD = "zcodeplus/inject.js";
const START_ANCHOR = "// ---- 注入槽位";
const END_ANCHOR = "// ---- 按钮注入";
const SLOT_ATTR = "data-zcode-composer-slot";
// 注入按钮组内的固定次序:回退 → 撤销 → 增强。
const REWIND = 10;
const UNDO = 20;
const ENHANCE = 30;

function loadSlotSection(rel) {
  const src = payloadText(rel);
  const start = src.indexOf(START_ANCHOR);
  const end = src.indexOf(END_ANCHOR, start);
  assert.ok(start >= 0 && end > start, `slot section anchors must exist in ${rel}`);
  return src.slice(start, end);
}

function declaredSlot(rel, name) {
  const match = payloadText(rel).match(new RegExp(`const ${name} = (\\d+);`));
  assert.ok(match, `${rel} must declare ${name}`);
  return Number(match[1]);
}

class El {
  constructor(tag) {
    this.tag = tag;
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
  }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  hasAttribute(name) { return this.attrs.has(name); }
  appendChild(el) { return this.insertBefore(el, null); }
  insertBefore(el, ref) {
    if (el.parentElement) {
      const at = el.parentElement.children.indexOf(el);
      if (at >= 0) el.parentElement.children.splice(at, 1);
    }
    const index = ref === null ? this.children.length : this.children.indexOf(ref);
    assert.ok(index >= 0, "insertBefore reference must be a child of the target");
    this.children.splice(index, 0, el);
    el.parentElement = this;
    return el;
  }
  order() { return this.children.map((el) => el.getAttribute(SLOT_ATTR)); }
}

function loadPlacer(rel, slot) {
  const factory = new Function(
    "SLOT", "SLOT_ATTR",
    loadSlotSection(rel) + "\nreturn { placeInHost, isPlaced, slotOf };",
  );
  return factory(slot, SLOT_ATTR);
}

function makeButton(slot) {
  const el = new El("button");
  el.setAttribute(SLOT_ATTR, String(slot));
  return el;
}

function makeToolbar() {
  const host = new El("div");
  host.appendChild(new El("button")); // ZCode 自己的控件,没有 slot 标记
  return host;
}

test("both runtimes agree on the slot contract", () => {
  assert.equal(declaredSlot(REWIND_PAYLOAD, "SLOT"), REWIND);
  assert.equal(declaredSlot(ENHANCE_PAYLOAD, "SLOT"), ENHANCE);
  assert.equal(declaredSlot(ENHANCE_PAYLOAD, "UNDO_SLOT"), UNDO);
  assert.ok(REWIND < UNDO && UNDO < ENHANCE, "slots must order rewind before undo before enhance");
  for (const rel of [REWIND_PAYLOAD, ENHANCE_PAYLOAD]) {
    assert.match(payloadText(rel), new RegExp(`const SLOT_ATTR = "${SLOT_ATTR}";`));
  }
});

test("placement targets the toolbar's stable container, not a conditional control", () => {
  for (const rel of [REWIND_PAYLOAD, ENHANCE_PAYLOAD]) {
    const src = payloadText(rel);
    assert.ok(src.includes("'[data-composer-leading-content]'"), `${rel} must target the leading toolbar group`);
    assert.ok(!src.includes("function findModeAnchor"), `${rel} must not re-resolve a volatile testid anchor`);
    assert.ok(!src.includes("function findAnchorFallback"), `${rel} must not fall back to an arbitrary ancestor's last button`);
  }
});

test("rewind and enhance converge on one order whichever injects first", () => {
  for (const first of ["enhance", "rewind"]) {
    const host = makeToolbar();
    const rewind = loadPlacer(REWIND_PAYLOAD, REWIND);
    const enhance = loadPlacer(ENHANCE_PAYLOAD, ENHANCE);
    const rewindButton = makeButton(REWIND);
    const enhanceButton = makeButton(ENHANCE);
    const place = {
      rewind: () => rewind.placeInHost(host, rewindButton, REWIND),
      enhance: () => enhance.placeInHost(host, enhanceButton, ENHANCE),
    };
    place[first]();
    place[first === "enhance" ? "rewind" : "enhance"]();
    assert.deepEqual(host.order(), [null, String(REWIND), String(ENHANCE)], `first injector: ${first}`);
  }
});

test("repeated placement passes are idempotent", () => {
  const host = makeToolbar();
  const rewind = loadPlacer(REWIND_PAYLOAD, REWIND);
  const enhance = loadPlacer(ENHANCE_PAYLOAD, ENHANCE);
  const rewindButton = makeButton(REWIND);
  const enhanceButton = makeButton(ENHANCE);
  rewind.placeInHost(host, rewindButton, REWIND);
  enhance.placeInHost(host, enhanceButton, ENHANCE);
  const settled = [...host.children];
  for (let pass = 0; pass < 5; pass++) {
    if (!rewind.isPlaced(host, rewindButton, REWIND)) rewind.placeInHost(host, rewindButton, REWIND);
    if (!enhance.isPlaced(host, enhanceButton, ENHANCE)) enhance.placeInHost(host, enhanceButton, ENHANCE);
  }
  assert.deepEqual(host.children, settled, "polling must not move already placed buttons");
});

test("undo lands between rewind and enhance", () => {
  const host = makeToolbar();
  const enhance = loadPlacer(ENHANCE_PAYLOAD, ENHANCE);
  const rewind = loadPlacer(REWIND_PAYLOAD, REWIND);
  rewind.placeInHost(host, makeButton(REWIND), REWIND);
  const enhanceButton = makeButton(ENHANCE);
  enhance.placeInHost(host, enhanceButton, ENHANCE);
  const undoButton = makeButton(UNDO);
  enhance.placeInHost(host, undoButton, UNDO);
  assert.deepEqual(host.order(), [null, String(REWIND), String(UNDO), String(ENHANCE)]);
});

test("a button re-parented or reordered by React is pulled back", () => {
  const host = makeToolbar();
  const rewind = loadPlacer(REWIND_PAYLOAD, REWIND);
  const enhance = loadPlacer(ENHANCE_PAYLOAD, ENHANCE);
  const rewindButton = makeButton(REWIND);
  const enhanceButton = makeButton(ENHANCE);
  rewind.placeInHost(host, rewindButton, REWIND);
  enhance.placeInHost(host, enhanceButton, ENHANCE);

  // React 换掉工具行容器:按钮留在旧容器里,必须认出来并重新落位。
  const detached = new El("div");
  detached.appendChild(rewindButton);
  assert.equal(rewind.isPlaced(host, rewindButton, REWIND), false);
  rewind.placeInHost(host, rewindButton, REWIND);
  assert.deepEqual(host.order(), [null, String(REWIND), String(ENHANCE)]);

  // React 把增强按钮挪到回退按钮前面:次序被打乱,同样要认出来。
  host.insertBefore(enhanceButton, rewindButton);
  assert.equal(enhance.isPlaced(host, enhanceButton, ENHANCE), false);
  enhance.placeInHost(host, enhanceButton, ENHANCE);
  assert.deepEqual(host.order(), [null, String(REWIND), String(ENHANCE)]);
});
