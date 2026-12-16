/*
ZCode 会话回退 / 分支(session rewind)注入脚本 —— zcode-suite 特性 3。
社区实现,非 ZCode 官方产品。

作用:在输入框工具条注入「会话回退」按钮(history 时钟图标,风格取自 Lucide)。点击后
在**当前会话窗口内**弹出模态面板(不覆盖整个应用),按会话库中的真实用户轮次列出历史:
  · 主列表只列当前分支上可回退的轮次,最新的排在最上面;
  · 被之前回退移出分支的轮次收进「已隐藏」子面板,只读展示,不干扰主流程;
  · 点「回退到此轮之前」在面板内二次确认,确认后自动向输入框写入并发送
    /rewind cascade conversation <messageId> —— 会话回退到该轮之前(工作区文件不改动)。
  · 「分叉新会话」确认后自动发送 /fork —— 从最新工作区检查点分叉出新会话。
  · 回退确认里可选「同时清除会话里已显示的『模型已切换』标记」:会话历史里那些
    ⇄ 分隔线(timeline_event / model_change)不随回退消失——运行时的回退只截断
    对话,且它把这些标记作为保留消息留在分支上;运行时也没有删除单条历史的命令,
    本特性又不直接写会话库。因此这里做的是**界面隐藏**:回退前先记下当前显示的
    标记特征,发送成功后隐藏它们(含之后重渲染出来的同一批),刷新/重启后依然生效;
    面板底部可「恢复标记」还原显示。会话库中的记录始终保留,不改动。
命令由 ZCode 运行时自己执行与持久化;本脚本只在会话空闲时写入并发送,避免把回退/分叉控制命令排进生成中的会话队列。

依赖:window.zcodeSessionRewind(preload 注入)。
*/
(() => {
  "use strict";
  if (window.__ZCODE_SESSION_REWIND_V1_UI__) return;
  window.__ZCODE_SESSION_REWIND_V1_UI__ = true;

  const VERSION = globalThis.__zcodeSessionRewindVersion || "dev";
  const OWNER = "session-rewind-v1";
  const BUTTON_ID = `zcode-sr-btn-${OWNER}`;
  const PANEL_ID = `zcode-sr-panel-${OWNER}`;
  const STYLE_ID = `zcode-sr-style-${OWNER}`;
  const TOAST_ID = `zcode-sr-toast-${OWNER}`;
  const POLL_MS = 1200;
  // 「模型已切换」分隔线:渲染层给这类行打的固定属性(见 out/renderer 的 timelineMarker 行)。
  const MARKER_SELECTOR = '[data-row-kind="timelineMarker"][data-marker-type="modelChange"]';
  const MARKER_HIDDEN_ATTR = "data-sr-marker-hidden";
  const MARKER_STORE_KEY = "zcode-sr-clear-markers-v1";
  const MARKER_SIG_LIMIT = 300;
  const MARKER_SESSION_LIMIT = 8;

  const COMPOSER_SELECTORS = ['[data-testid="v4-composer"]', '[data-testid="chat-composer"]', '[data-testid="chat-input"]'];
  const INPUT_SELECTORS = ['[data-testid="v4-composer-input"]', '[data-testid="chat-input"]'];
  // 注入容器取 ZCode 工具行自带的左侧工具组,与"当前渲染了哪些控件"无关。
  // 不能再用 testid 锚点:模式切换、推理档位、cua 入口都按当前模型条件渲染,
  // 锚点会随之漂移,兜底更会插到任意祖先的最后一个按钮前。
  const HOST_SELECTORS = ['[data-composer-leading-content]', '[data-composer-leading-actions]'];
  const SLOT_ATTR = "data-zcode-composer-slot";
  // 注入按钮组内的固定次序:回退(10) → 撤销(20) → 增强(30)。
  const SLOT = 10;
  const SEND_SELECTORS = ['[data-testid="chat-send-button"]', '[data-testid="v4-composer-send"]', 'button[type="submit"]'];

  let disposed = false;
  const listeners = [];
  function listen(target, event, handler, options) {
    target.addEventListener(event, handler, options);
    listeners.push(() => target.removeEventListener(event, handler, options));
  }

  // ---- 桥接 ----
  function available() {
    return window.zcodeSessionRewind && typeof window.zcodeSessionRewind.request === "function";
  }
  function clientRequest(type, extra = {}) {
    if (!available()) {
      return Promise.reject(new Error("会话回退主进程未连接:请确认 zcode-suite 已安装并重启 ZCode"));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("请求超时(15 秒)")), 15000);
      window.zcodeSessionRewind.request(JSON.stringify({ type, ...extra })).then(
        (payloadJson) => {
          clearTimeout(timer);
          let data;
          try { data = typeof payloadJson === "string" ? JSON.parse(payloadJson) : payloadJson; } catch { data = { ok: false, error: "返回数据无效" }; }
          if (data && data.ok) resolve(data);
          else reject(new Error((data && data.error) || "处理失败"));
        },
        (error) => { clearTimeout(timer); reject(new Error(String((error && error.message) || error))); },
      );
    });
  }

  // ---- DOM 工具 ----
  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  // ZCode 量工具行宽度时会 cloneNode 整条工具行、临时插进 DOM 再删掉,副本里连
  // 我们的按钮一起复制。所以认按钮先在容器内查(容器里只可能是真身),再退回全页;
  // 容器本身也按文档顺序取第一个,拿到的永远是真实工具行而不是副本。
  function findOwnButton(host) {
    const own = host ? host.querySelector(`#${BUTTON_ID}`) : null;
    return own || document.getElementById(BUTTON_ID);
  }
  // 工具行左侧工具组;找不到时退到 composer 自身,绝不落到右侧操作组。
  function findToolbarHost(scope) {
    if (!scope) return null;
    for (const sel of HOST_SELECTORS) {
      const host = scope.querySelector(sel);
      if (host) return host;
    }
    return scope;
  }
  function findComposerScope() {
    const scopes = [];
    for (const sel of COMPOSER_SELECTORS) {
      for (const el of document.querySelectorAll(sel)) {
        if (el && isVisible(el) && !scopes.includes(el)) scopes.push(el);
      }
    }
    if (!scopes.length) return null;
    const focused = scopes.find((s) => s.contains(document.activeElement));
    if (focused) return focused;
    return scopes.reduce((best, el) => (el.getBoundingClientRect().top > best.getBoundingClientRect().top ? el : best), scopes[0]);
  }
  function findComposerInput() {
    const scope = findComposerScope();
    const root = scope || document;
    for (const sel of INPUT_SELECTORS) {
      // 先在本 composer 内找:分屏时全页 querySelector 会认到另一个窗格的输入框。
      const scoped = root.querySelector(sel);
      if (scoped && isVisible(scoped) && (scoped.tagName === "TEXTAREA" || scoped.isContentEditable)) return scoped;
      if (root === document) continue;
      const el = document.querySelector(sel);
      if (el && isVisible(el) && (el.tagName === "TEXTAREA" || el.isContentEditable)) return el;
    }
    let best = null, bestTop = -Infinity;
    for (const el of root.querySelectorAll('textarea, [contenteditable="true"]')) {
      if (!isVisible(el) || el.disabled || el.readOnly) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 200 || r.height < 24) continue;
      if (scope && !scope.contains(el)) continue;
      if (r.top < window.innerHeight * 0.3) continue;
      if (r.top > bestTop) { bestTop = r.top; best = el; }
    }
    return best;
  }
  function readText(el) {
    if (!el) return "";
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") return el.value;
    return el.innerText || el.textContent || "";
  }
  // 会话窗口根节点:优先取当前输入框所在的分屏/会话,避免多窗格时认错。
  function findSessionPane() {
    const scope = findComposerScope();
    if (scope) {
      const own = scope.closest("[data-session-id]");
      if (own && isVisible(own)) return own;
    }
    const nodes = [...document.querySelectorAll("[data-session-id]")].filter(isVisible);
    if (!nodes.length) return null;
    return nodes.reduce((best, el) => {
      const r = el.getBoundingClientRect();
      const b = best.getBoundingClientRect();
      return r.width * r.height > b.width * b.height ? el : best;
    });
  }
  function currentSessionId() {
    const pane = findSessionPane();
    const id = pane && pane.getAttribute("data-session-id");
    return id && id !== "draft" ? id : "";
  }

  // ---- 样式 ----
  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const st = document.createElement("style");
    st.id = STYLE_ID;
    st.textContent = `
      #${BUTTON_ID} {
        display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;
        flex: 0 0 30px; width: 30px; min-width: 30px; height: 30px; padding: 0; margin: 0 2px;
        border: none; border-radius: 8px; cursor: pointer; background: transparent; color: inherit;
        line-height: 1; transition: background .15s ease; vertical-align: middle;
      }
      #${BUTTON_ID}:hover { background: rgba(127,127,127,.18); }
      #${BUTTON_ID}[data-open="1"] { background: rgba(127,127,127,.22); }
      #${BUTTON_ID} svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
      #${TOAST_ID} {
        position: fixed; bottom: 140px; left: 50%; transform: translateX(-50%); z-index: 2147483647;
        box-sizing: border-box; padding: 8px 12px; border-radius: 8px; max-width: min(560px, calc(100vw - 32px));
        background: rgba(30,30,30,.92); color: #fff; font: 13px/20px system-ui, sans-serif;
        box-shadow: 0 4px 16px rgba(0,0,0,.25); pointer-events: none; overflow-wrap: anywhere;
        opacity: 0; visibility: hidden; transition: opacity .15s ease;
      }
      #${TOAST_ID}[data-show="1"] { opacity: 1; visibility: visible; }
      #${TOAST_ID}[data-kind="err"] { background: rgba(160,40,40,.95); }
      /* 模态遮罩默认铺满视口;打开时会按会话窗口 rect 收窄(见 positionOverlay),
         使其视觉上只属于当前会话窗口,而不是覆盖整个应用。 */
      #${PANEL_ID} { position: fixed; inset: 0; z-index: 2147483647; background: rgba(0,0,0,.35);
        display: flex; align-items: center; justify-content: center; padding: 14px; border-radius: 10px;
        color-scheme: light dark; font: 13px/1.5 system-ui, sans-serif; }
      #${PANEL_ID}, #${PANEL_ID} * { box-sizing: border-box; }
      #${PANEL_ID} [hidden] { display: none !important; }
      #${PANEL_ID} .sr-panel { width: 560px; max-width: 100%; max-height: 100%;
        background: var(--theme-surface-color, light-dark(#fff,#242424));
        color: var(--theme-color-text, light-dark(#222,#eee)); border-radius: 10px;
        box-shadow: 0 10px 40px rgba(0,0,0,.3); display: flex; flex-direction: column; overflow: hidden; }
      #${PANEL_ID} .sr-header, #${PANEL_ID} .sr-footer { display: flex; align-items: center; gap: 8px; padding: 12px 18px; flex: 0 0 auto; }
      #${PANEL_ID} .sr-header { border-bottom: 1px solid rgba(127,127,127,.22); }
      #${PANEL_ID} .sr-footer { border-top: 1px solid rgba(127,127,127,.22); }
      #${PANEL_ID} h3 { margin: 0; font-size: 15px; font-weight: 600; flex: 1; min-width: 0; }
      #${PANEL_ID} h3 small { font-weight: 400; font-size: 12px; color: light-dark(#666,#bbb); }
      #${PANEL_ID} .sr-tabs { display: flex; gap: 6px; padding: 10px 18px 0; flex: 0 0 auto; }
      #${PANEL_ID} .sr-tabs button { flex: 1 1 0; min-height: 30px; padding: 4px 8px; border-radius: 7px;
        border: 1px solid transparent; background: rgba(127,127,127,.12); color: inherit;
        cursor: pointer; font: inherit; font-size: 12px; }
      #${PANEL_ID} .sr-tabs button:hover { background: rgba(127,127,127,.18); }
      #${PANEL_ID} .sr-tabs button[aria-selected="true"] { background: rgba(127,127,127,.24);
        border-color: rgba(127,127,127,.45); font-weight: 600; }
      #${PANEL_ID} .sr-count { opacity: .75; margin-left: 3px; }
      #${PANEL_ID} .sr-body { padding: 12px 18px 14px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
      #${PANEL_ID} .sr-note { margin: 0 0 10px; padding: 8px 10px; border-radius: 6px; font-size: 12px;
        background: rgba(127,127,127,.12); color: light-dark(#444,#ccc); }
      #${PANEL_ID} button { flex-shrink: 0; min-height: 30px; padding: 4px 10px; border-radius: 6px;
        border: 1px solid rgba(127,127,127,.4); background: transparent; color: inherit; cursor: pointer; font: inherit; }
      #${PANEL_ID} button:hover:not(:disabled) { background: rgba(127,127,127,.12); }
      #${PANEL_ID} button:disabled { opacity: .5; cursor: default; }
      #${PANEL_ID} button.sr-primary { background: light-dark(#222,#eee); color: light-dark(#fff,#222); border-color: transparent; font-weight: 600; }
      #${PANEL_ID} button.sr-primary:hover:not(:disabled) { background: light-dark(#444,#ccc); }
      #${PANEL_ID} button.sr-danger { border-color: rgba(200,60,60,.55); color: light-dark(#b02a2a,#ff9a9a); font-weight: 600; }
      #${PANEL_ID} button.sr-danger:hover:not(:disabled) { background: rgba(200,60,60,.14); }
      #${PANEL_ID} button.sr-icon { display: grid; place-items: center; width: 30px; padding: 0; border: 0; }
      #${PANEL_ID} button.sr-icon svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.75; }
      #${PANEL_ID} .sr-status { margin-right: auto; min-width: 0; font-size: 12px; color: light-dark(#666,#bbb);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #${PANEL_ID} .sr-list { display: flex; flex-direction: column; gap: 6px; }
      #${PANEL_ID} .sr-turn { border: 1px solid rgba(127,127,127,.25); border-radius: 7px; padding: 8px 10px; }
      #${PANEL_ID} .sr-turn[data-hidden="1"] { opacity: .62; }
      #${PANEL_ID} .sr-turn[data-hidden="1"] .sr-badge { background: rgba(127,127,127,.25); }
      #${PANEL_ID} .sr-turn[data-current="1"] { border-color: light-dark(#2773c7,#88bfff); }
      #${PANEL_ID} .sr-meta { display: flex; align-items: center; gap: 8px; font-size: 12px;
        color: light-dark(#666,#bbb); margin-bottom: 4px; flex-wrap: wrap; }
      #${PANEL_ID} .sr-badge { padding: 1px 6px; border-radius: 999px; background: rgba(127,127,127,.18); font-size: 11px; }
      #${PANEL_ID} .sr-badge.sr-cur { background: light-dark(#dbe9fb,#2b425f); color: light-dark(#16508f,#cfe3ff); }
      #${PANEL_ID} .sr-text { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 88px; overflow-y: auto; }
      #${PANEL_ID} .sr-actions { display: flex; gap: 8px; margin-top: 8px; }
      #${PANEL_ID} .sr-empty { padding: 20px; text-align: center; color: light-dark(#666,#bbb); }
      #${PANEL_ID} .sr-confirm-title { margin: 2px 0 10px; font-size: 14px; font-weight: 600; }
      #${PANEL_ID} .sr-confirm-lines p { margin: 0 0 9px; }
      #${PANEL_ID} .sr-quote { display: block; padding: 8px 10px; border-radius: 6px;
        background: rgba(127,127,127,.12); overflow-wrap: anywhere; }
      #${PANEL_ID} .sr-warn { color: light-dark(#a35b00,#ffc46b); }
      #${PANEL_ID} code { font: 12px ui-monospace, monospace; background: rgba(127,127,127,.15);
        padding: 1px 4px; border-radius: 3px; overflow-wrap: anywhere; }
      #${PANEL_ID} :focus-visible { outline: 2px solid light-dark(#2773c7,#88bfff); outline-offset: 2px; }
      #${PANEL_ID} .sr-check { display: flex; align-items: flex-start; gap: 8px; margin: 10px 0 2px;
        padding: 9px 10px; border: 1px solid rgba(127,127,127,.3); border-radius: 7px; cursor: pointer; }
      #${PANEL_ID} .sr-check input { margin: 2px 0 0; flex: 0 0 auto; accent-color: light-dark(#2773c7,#88bfff); }
      #${PANEL_ID} .sr-check small { display: block; margin-top: 3px; color: light-dark(#666,#bbb); font-size: 11px; }
      /* 被「清除」的模型切换分隔线:只做界面隐藏,行仍在 DOM 里(React 管理的节点不能直接摘除)。 */
      [${MARKER_HIDDEN_ATTR}="1"] { display: none !important; }
    `;
    document.head.appendChild(st);
  }

  // ---- Toast ----
  let toastTimer = 0;
  function ensureToast() {
    if (document.getElementById(TOAST_ID)) return;
    const t = document.createElement("div");
    t.id = TOAST_ID;
    t.setAttribute("role", "status");
    t.setAttribute("aria-live", "polite");
    document.body.appendChild(t);
  }
  function toast(msg, kind) {
    if (disposed) return;
    ensureToast();
    const t = document.getElementById(TOAST_ID);
    if (!t) return;
    t.textContent = msg;
    t.dataset.kind = kind === "err" ? "err" : "ok";
    t.dataset.show = "1";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { if (t) t.dataset.show = "0"; }, kind === "err" ? 5000 : 2500);
  }

  // ---- 写入斜杠命令并自动发送 ----
  function waitUntil(check, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    return new Promise((resolve) => {
      (function poll() {
        let ok = false;
        try { ok = !!check(); } catch { ok = false; }
        if (ok) return resolve(true);
        if (Date.now() >= deadline) return resolve(false);
        setTimeout(poll, 40);
      })();
    });
  }
  function findSendButton() {
    const scope = findComposerScope() || document;
    for (const sel of SEND_SELECTORS) {
      const el = scope.querySelector(sel) || document.querySelector(sel);
      if (el && isVisible(el) && !el.disabled) return el;
    }
    return null;
  }
  // 同一个按钮在生成中会变成"停止"。回退/分叉是控制命令,不能排队到生成结束后执行。
  function isGenerating() {
    const pane = findSessionPane() || document;
    for (const el of pane.querySelectorAll('[data-running="true"]')) {
      if (isVisible(el)) return true;
    }
    return false;
  }
  function isStopButton(btn) {
    const label = `${btn.getAttribute("aria-label") || ""} ${btn.getAttribute("title") || ""}`;
    return /stop|中止|停止|中断/i.test(label);
  }
  // 自动发送只适用于空闲会话,且必须确认发送按钮可用;不使用 Enter 兜底,避免队列滞留。
  async function runSlashCommand(command) {
    if (isGenerating()) throw new Error("当前会话正在生成中,回退/分叉命令不会排队;请等待当前任务完成后重试");
    const input = findComposerInput();
    if (!input) throw new Error("未找到输入框");
    input.focus({ preventScroll: true });
    await clientRequest("insertText", { text: command });
    const commandText = String(command).trim();
    const composerText = () => {
      const el = input.isConnected ? input : findComposerInput();
      return el ? readText(el).trim() : null;
    };
    if (!(await waitUntil(() => composerText() === commandText, 1200))) {
      throw new Error("输入框未接受命令,请手动粘贴:" + command);
    }
    const leftComposer = () => composerText() !== commandText;
    const rejectIfGenerating = () => {
      if (isGenerating()) throw new Error("会话已开始生成,命令未发送且仍在输入框中;删除命令后重试");
    };
    rejectIfGenerating();
    let btn = null;
    await waitUntil(() => {
      const b = findSendButton();
      btn = b && !isStopButton(b) ? b : null;
      return !!btn;
    }, 1500);
    rejectIfGenerating();
    if (!btn) throw new Error("未找到可用发送按钮,命令仍在输入框中;请检查后手动发送或删除");
    btn.click();
    if (await waitUntil(leftComposer, 1500)) return { sent: true, via: "button" };
    rejectIfGenerating();
    throw new Error("发送按钮未能确认命令已离开输入框;请检查输入框后再操作");
  }

  // 输入框清空只表示发送成功;必须看到运行时提交了新的分支才算回退完成。
  async function rewindConversation(sessionId, messageId) {
    const before = await clientRequest("listTurns", { sessionId });
    if (!before.turns.some((turn) => turn.messageId === messageId && turn.visible)) {
      throw new Error("所选轮次已不在当前分支,请刷新后重试");
    }
    if (currentSessionId() !== sessionId) throw new Error("当前会话已切换,请重新打开回退面板");
    await runSlashCommand(`/rewind cascade conversation ${messageId}`);
    const deadline = Date.now() + 10000;
    while (!disposed) {
      const after = await clientRequest("listTurns", { sessionId });
      if (after.session.targetMessageId === messageId &&
          after.session.branchGeneration > before.session.branchGeneration &&
          after.turns.some((turn) => turn.messageId === messageId && !turn.visible)) {
        return;
      }
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error("命令已发送,但未确认实际回退;请重新安装 zcode-suite 并重启 ZCode 后重试");
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function fmtTime(ms) {
    try { return new Date(ms).toLocaleString(); } catch { return ""; }
  }

  // ---- 「模型已切换」标记清除(仅界面隐藏,不改会话库) ----
  // 这些分隔线是 timeline_event/model_change 消息,运行时回退时会保留在分支上,
  // 也没有删除单条历史的命令。这里按"回退前捕获到的显示特征"隐藏对应行:
  //   · 特征 = 行的文字(含 → 时拆成左右两段,并保留一组模型关键词做宽松匹配);
  //   · 存在 localStorage(按会话),刷新/重启/重新渲染后持续生效;
  //   · 同一会话只隐藏捕获过的那几类标记,之后新产生的切换标记照常显示。
  function normalizeMarkerText(s) {
    return String(s || "").replace(/\s*→\s*/g, " → ").replace(/\s+/g, " ").trim();
  }
  function markerSignature(text) {
    const t = normalizeMarkerText(text);
    if (!t) return null;
    const i = t.indexOf(" → ");
    if (i < 0) return { t };
    return { l: t.slice(0, i).trim(), r: t.slice(i + 3).trim() };
  }
  function sigKey(sig) {
    return sig.l !== undefined ? `p|${sig.l}|${sig.r}` : `t|${sig.t}`;
  }
  function sigTokens(s) {
    return normalizeMarkerText(s).split(" ").filter((w) => w.length >= 4 && /[A-Za-z0-9]/.test(w));
  }
  // 精确匹配整行文字;不中时退回"两侧模型关键词都在"的宽松匹配,
  // 以容忍显示名/界面语言带来的措辞差异。
  function sigMatchesRowText(sig, text) {
    const t = normalizeMarkerText(text);
    if (!t) return false;
    if (sig.l === undefined) return t === sig.t;
    if (t === `${sig.l} → ${sig.r}`) return true;
    if (!t.includes("→")) return false;
    const left = sigTokens(sig.l), right = sigTokens(sig.r);
    if (!left.length || !right.length) return false;
    return left.every((w) => t.includes(w)) && right.every((w) => t.includes(w));
  }

  let markerStore = null;
  function loadMarkerStore() {
    if (markerStore) return markerStore;
    let parsed = null;
    try { parsed = JSON.parse(localStorage.getItem(MARKER_STORE_KEY) || "null"); } catch { parsed = null; }
    markerStore = parsed && typeof parsed === "object" && parsed.sessions && typeof parsed.sessions === "object"
      ? { v: 1, pref: parsed.pref !== false, sessions: parsed.sessions }
      : { v: 1, pref: true, sessions: {} };
    return markerStore;
  }
  function saveMarkerStore() {
    const store = loadMarkerStore();
    const entries = Object.entries(store.sessions).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
    for (const [sid] of entries.slice(MARKER_SESSION_LIMIT)) delete store.sessions[sid];
    try { localStorage.setItem(MARKER_STORE_KEY, JSON.stringify(store)); } catch {}
  }
  function markerPref() {
    return loadMarkerStore().pref !== false;
  }
  function setMarkerPref(on) {
    loadMarkerStore().pref = !!on;
    saveMarkerStore();
  }
  function storedSigs(sessionId) {
    const entry = sessionId ? loadMarkerStore().sessions[sessionId] : null;
    return entry && Array.isArray(entry.sigs) ? entry.sigs : [];
  }
  function countStoredSigs(sessionId) {
    return storedSigs(sessionId).length;
  }
  // 捕获当前会话窗口里已渲染出来的标记(回退前调用,此时行还在)。
  function captureMarkerSigs() {
    const pane = findSessionPane() || document;
    const sigs = [];
    const seen = new Set();
    for (const el of pane.querySelectorAll(MARKER_SELECTOR)) {
      const sig = markerSignature(el.textContent);
      if (!sig) continue;
      const key = sigKey(sig);
      if (seen.has(key)) continue;
      seen.add(key);
      sigs.push(sig);
    }
    return sigs;
  }
  function mergeMarkerSigs(sessionId, sigs) {
    if (!sessionId || !sigs.length) return 0;
    const store = loadMarkerStore();
    const entry = store.sessions[sessionId] || (store.sessions[sessionId] = { sigs: [], at: 0 });
    const known = new Set((entry.sigs || []).map(sigKey));
    let added = 0;
    for (const sig of sigs) {
      const key = sigKey(sig);
      if (known.has(key)) continue;
      known.add(key);
      entry.sigs.push(sig);
      added++;
    }
    if (entry.sigs.length > MARKER_SIG_LIMIT) entry.sigs.splice(0, entry.sigs.length - MARKER_SIG_LIMIT);
    entry.at = Date.now();
    saveMarkerStore();
    return added;
  }
  // 把当前会话里匹配到已存特征的标记行隐藏,返回新隐藏的行数。
  function applyMarkerHiding(sessionId) {
    const sigs = storedSigs(sessionId);
    if (!sigs.length) return 0;
    const pane = findSessionPane() || document;
    let hidden = 0;
    for (const el of pane.querySelectorAll(MARKER_SELECTOR)) {
      if (el.getAttribute(MARKER_HIDDEN_ATTR) === "1") continue;
      if (sigs.some((sig) => sigMatchesRowText(sig, el.textContent))) {
        el.setAttribute(MARKER_HIDDEN_ATTR, "1");
        hidden++;
      }
    }
    return hidden;
  }
  function restoreMarkers(sessionId) {
    const store = loadMarkerStore();
    const n = countStoredSigs(sessionId);
    if (sessionId && store.sessions[sessionId]) {
      delete store.sessions[sessionId];
      saveMarkerStore();
    }
    for (const el of document.querySelectorAll(`[${MARKER_HIDDEN_ATTR}="1"]`)) el.removeAttribute(MARKER_HIDDEN_ATTR);
    return n;
  }
  // 兜底清扫:面板未开、会话切换、React 重渲染后都由它把已清除的标记重新隐藏。
  function sweepModelMarkers() {
    if (disposed) return;
    const sid = currentSessionId();
    if (!sid || !countStoredSigs(sid)) return;
    applyMarkerHiding(sid);
  }

  // ---- 会话窗口内的模态面板 ----
  let panelOpen = false;
  let panelCleanup = null;

  async function openPanel() {
    if (disposed || panelOpen) return;
    const sessionId = currentSessionId();
    if (!sessionId) { toast("当前没有活动会话(新草稿);先开始一个会话", "err"); return; }
    ensureStyles();
    panelOpen = true;

    const overlay = document.createElement("div");
    overlay.id = PANEL_ID;
    overlay.innerHTML = `
      <div class="sr-panel" role="dialog" aria-modal="true" aria-labelledby="sr-title" tabindex="-1">
        <header class="sr-header">
          <h3 id="sr-title">会话回退 / 分支 <small>${escapeHtml(VERSION)}</small></h3>
          <button class="sr-icon" data-sr="close" type="button" aria-label="关闭" title="关闭">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m18 6-12 12M6 6l12 12"/></svg>
          </button>
        </header>
        <div class="sr-tabs" data-sr="tabs" role="tablist" hidden></div>
        <div class="sr-body" data-sr="body"></div>
        <footer class="sr-footer" data-sr="footer"></footer>
      </div>`;
    document.body.appendChild(overlay);
    const q = (k) => overlay.querySelector(`[data-sr="${k}"]`);
    const tabsEl = q("tabs"), body = q("body"), footer = q("footer");

    // 把遮罩收窄到当前会话窗口的矩形,使弹窗"属于"会话窗口。
    function positionOverlay() {
      const pane = findSessionPane();
      const r = pane ? pane.getBoundingClientRect() : null;
      if (!r || r.width < 240 || r.height < 200) {
        overlay.style.left = ""; overlay.style.top = "";
        overlay.style.width = ""; overlay.style.height = "";
        overlay.style.right = ""; overlay.style.bottom = "";
        return;
      }
      overlay.style.left = Math.round(r.left) + "px";
      overlay.style.top = Math.round(r.top) + "px";
      overlay.style.width = Math.round(r.width) + "px";
      overlay.style.height = Math.round(r.height) + "px";
      overlay.style.right = "auto";
      overlay.style.bottom = "auto";
    }
    const onResize = () => positionOverlay();
    positionOverlay();
    window.addEventListener("resize", onResize);
    findOwnButton()?.setAttribute("data-open", "1");

    let data = null;
    let tab = "active";         // "active"(当前分支) | "hidden"(已隐藏子面板)
    let view = "list";          // "list" | "confirm"
    let confirmSpec = null;

    function close() {
      overlay.remove();
      panelOpen = false;
      window.removeEventListener("resize", onResize);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onOutside, true);
      findOwnButton()?.setAttribute("data-open", "0");
      panelCleanup = null;
    }
    function onKey(ev) {
      if (ev.key !== "Escape" || !overlay.isConnected) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (view === "confirm") { backToList(); return; }
      close();
    }
    // 点面板外(如侧栏)也关闭:遮罩只覆盖会话窗口,不阻挡应用其余部分,
    // 若不监听就会留下一块"看着像卡住"的弹窗。
    function onOutside(ev) {
      if (!overlay.isConnected) return;
      if (overlay.contains(ev.target)) return;
      if (ev.target.closest?.(`#${BUTTON_ID}`)) return;
      close();
    }
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onOutside, true);
    overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
    q("close").addEventListener("click", close);

    function setStatus(t) {
      const s = footer.querySelector('[data-sr="status"]');
      if (s) s.textContent = t || "";
    }
    function backToList() { view = "list"; confirmSpec = null; render(); }

    function counts() {
      const turns = (data && data.turns) || [];
      return { active: turns.filter((t) => t.visible), hidden: turns.filter((t) => !t.visible) };
    }

    async function loadTurns() {
      view = "list";
      confirmSpec = null;
      tabsEl.hidden = true;
      body.innerHTML = '<div class="sr-empty">读取中...</div>';
      footer.innerHTML = "";
      try {
        data = await clientRequest("listTurns", { sessionId });
        render();
      } catch (error) {
        data = null;
        body.innerHTML = `<div class="sr-empty">读取失败:${escapeHtml(String(error.message || error))}</div>`;
        footer.innerHTML = '<span class="sr-status">读取失败</span>';
      }
    }

    function render() {
      if (view === "confirm" && confirmSpec) return renderConfirm();
      return renderList();
    }

    function renderList() {
      const { active, hidden } = counts();
      if (tab === "hidden" && !hidden.length) tab = "active";

      // 只有存在隐藏轮次时才出现子面板标签,默认不把它们混进主列表。
      if (hidden.length) {
        tabsEl.hidden = false;
        tabsEl.innerHTML = `
          <button type="button" role="tab" data-sr-tab="active" aria-selected="${tab === "active"}">当前分支<span class="sr-count">${active.length}</span></button>
          <button type="button" role="tab" data-sr-tab="hidden" aria-selected="${tab === "hidden"}">已隐藏<span class="sr-count">${hidden.length}</span></button>`;
        for (const btn of tabsEl.querySelectorAll("[data-sr-tab]")) {
          btn.addEventListener("click", () => { tab = btn.dataset.srTab; render(); });
        }
      } else {
        tabsEl.hidden = true;
        tabsEl.innerHTML = "";
      }

      const list = tab === "hidden" ? hidden : active;
      // 倒序:最新的对话排在最上面。
      const ordered = [...list].sort((a, b) => b.sequence - a.sequence);
      const tipId = tab === "active" && ordered.length ? ordered[0].messageId : null;

      body.innerHTML = tab === "hidden"
        ? '<p class="sr-note">这些轮次已被之前的回退移出当前分支,不再出现在会话里,也不能被再次回退;原始记录仍保留在会话库中。</p><div class="sr-list" data-sr="list"></div>'
        : '<p class="sr-note">回退会把会话截断到所选提问<b>之前</b>(工作区文件不改动);确认后命令自动发送,之后可用当前(已切换的)模型继续。</p><div class="sr-list" data-sr="list"></div>';
      const listEl = body.querySelector('[data-sr="list"]');
      if (!ordered.length) {
        listEl.innerHTML = `<div class="sr-empty">${tab === "hidden" ? "没有已隐藏的轮次。" : "该会话还没有可回退的用户提问。"}</div>`;
      } else {
        for (const turn of ordered) {
          listEl.appendChild(buildTurnRow(turn, { readOnly: tab === "hidden", tip: turn.messageId === tipId }));
        }
      }

      const clearedCount = countStoredSigs(sessionId);
      footer.innerHTML = `
        <span class="sr-status" data-sr="status"></span>
        ${clearedCount ? `<button data-sr="restoreMarkers" type="button" title="恢复显示被隐藏的「模型已切换」标记">恢复标记 (${clearedCount})</button>` : ""}
        <button data-sr="reload" type="button">刷新</button>
        <button data-sr="fork" type="button">分叉新会话</button>`;
      footer.querySelector('[data-sr="reload"]').addEventListener("click", () => void loadTurns());
      footer.querySelector('[data-sr="fork"]').addEventListener("click", () => startFork());
      footer.querySelector('[data-sr="restoreMarkers"]')?.addEventListener("click", () => {
        const n = restoreMarkers(sessionId);
        render();
        toast(n ? `已恢复显示 ${n} 个模型切换标记` : "没有需要恢复的标记", "ok");
      });
      setStatus(
        (tab === "hidden" ? `已隐藏 ${hidden.length} 轮` : `当前分支可回退 ${active.length} 轮`) +
        (clearedCount ? ` · 已清除 ${clearedCount} 个模型切换标记` : ""),
      );
    }

    function buildTurnRow(turn, { readOnly, tip }) {
      const row = document.createElement("div");
      row.className = "sr-turn";
      if (readOnly) row.dataset.hidden = "1";
      if (tip) row.dataset.current = "1";
      const badges = [];
      if (tip) badges.push('<span class="sr-badge sr-cur">最新</span>');
      if (readOnly) badges.push('<span class="sr-badge">已隐藏</span>');
      badges.push(`<span class="sr-badge">#${turn.sequence}</span>`);
      if (turn.model) badges.push(`<span class="sr-badge">${escapeHtml(turn.model)}</span>`);
      row.innerHTML = `
        <div class="sr-meta">${badges.join("")}<span>${escapeHtml(fmtTime(turn.time))}</span></div>
        <div class="sr-text">${escapeHtml(turn.text || turn.preview || "(空)")}</div>`;
      if (!readOnly) {
        const actions = document.createElement("div");
        actions.className = "sr-actions";
        const rewind = document.createElement("button");
        rewind.type = "button";
        rewind.className = "sr-primary";
        rewind.textContent = "回退到此轮之前";
        rewind.addEventListener("click", () => startRewindConfirmation(turn));
        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = "复制命令";
        copy.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(buildRewindCommand(turn.messageId)); toast("命令已复制", "ok"); }
          catch { toast("无法访问剪贴板", "err"); }
        });
        actions.append(rewind, copy);
        row.appendChild(actions);
      }
      return row;
    }

    function buildRewindCommand(messageId) {
      return `/rewind cascade conversation ${messageId}`;
    }

    // 输入框里已有的草稿会被受信写入替换,确认前先告知,避免静默丢稿。
    function draftWarning() {
      const input = findComposerInput();
      const draft = input ? readText(input).trim() : "";
      return draft ? "输入框里已有内容,发送命令会替换它(未发送的草稿会丢失)。" : "";
    }

    function renderConfirm() {
      tabsEl.hidden = true;
      body.innerHTML = `
        <h4 class="sr-confirm-title">${confirmSpec.title}</h4>
        <div class="sr-confirm-lines">${confirmSpec.lines.map((l) => `<p>${l}</p>`).join("")}</div>` +
        (confirmSpec.markerOption
          ? `<label class="sr-check"><input type="checkbox" data-sr="clearMarkers"${markerPref() ? " checked" : ""}>
              <span>同时清除会话里已显示的「模型已切换」标记
                <small>只隐藏界面上的 ⇄ 分隔线;会话库中的记录保留,可在面板底部「恢复标记」还原。</small>
              </span>
            </label>`
          : "");
      footer.innerHTML = `
        <span class="sr-status" data-sr="status"></span>
        <button data-sr="back" type="button">返回</button>
        <button data-sr="ok" type="button" class="${confirmSpec.danger ? "sr-danger" : "sr-primary"}">${confirmSpec.okText}</button>`;
      const back = footer.querySelector('[data-sr="back"]');
      const ok = footer.querySelector('[data-sr="ok"]');
      const clearBox = body.querySelector('[data-sr="clearMarkers"]');
      back.addEventListener("click", backToList);
      ok.addEventListener("click", async () => {
        ok.disabled = true;
        back.disabled = true;
        setStatus("正在写入并发送命令...");
        try {
          await confirmSpec.run({ clearMarkers: clearBox ? !!clearBox.checked : false });
        } catch (error) {
          ok.disabled = false;
          back.disabled = false;
          setStatus("失败");
          toast(String(error.message || error), "err");
        }
      });
      ok.focus();
    }

    function startRewindConfirmation(turn) {
      const warn = draftWarning();
      view = "confirm";
      confirmSpec = {
        title: "确认回退并发送",
        danger: true,
        okText: "回退并自动发送",
        markerOption: true,
        lines: [
          "会话将回退到这一轮提问<b>之前</b>:",
          `<span class="sr-quote">「${escapeHtml((turn.preview || turn.text || "").slice(0, 90))}」</span>`,
          "该轮及其之后的回答会被移出当前分支(<b>工作区文件不改动</b>),之后可用当前模型继续。",
          `确认后自动发送:<code>/rewind cascade conversation ${escapeHtml(turn.messageId.slice(0, 24))}...</code>`,
          warn ? `<span class="sr-warn">${warn}</span>` : "",
        ].filter(Boolean),
        run: async ({ clearMarkers } = {}) => {
          // 先捕获再发送:命令一旦执行,时间线会重渲染,部分行就不在了。
          const sigs = clearMarkers ? captureMarkerSigs() : [];
          if (clearMarkers) setMarkerPref(true);
          else setMarkerPref(false);
          await rewindConversation(sessionId, turn.messageId);
          let hidden = 0;
          if (clearMarkers && sigs.length) {
            mergeMarkerSigs(sessionId, sigs);
            if (currentSessionId() === sessionId) hidden = applyMarkerHiding(sessionId);
          }
          toast(
            hidden
              ? `已回退到所选轮次之前,并清除 ${hidden} 个模型切换标记`
              : "已回退到所选轮次之前,可继续发送消息",
            "ok",
          );
          close();
        },
      };
      render();
    }

    function startFork() {
      const warn = draftWarning();
      view = "confirm";
      confirmSpec = {
        title: "确认分叉并发送",
        danger: false,
        okText: "分叉并自动发送",
        lines: [
          "将从<b>最新工作区检查点</b>分叉出一个新会话(原会话保留)。",
          "确认后自动发送:<code>/fork</code>",
          warn ? `<span class="sr-warn">${warn}</span>` : "",
        ].filter(Boolean),
        run: async () => {
          await runSlashCommand("/fork");
          toast("已发送分叉命令,运行时处理后会创建新会话", "ok");
          close();
        },
      };
      render();
    }

    panelCleanup = close;
    void loadTurns();
  }

  // ---- 注入槽位：固定容器 + 固定次序（回退/撤销/增强共用契约）----
  // 两个脚本各自注入、各自轮询,谁最后 append 谁就在最后;只有按 slot 落位、
  // 且"已就位就不动"才是幂等的,否则每一轮轮询都会把两个按钮换一次位置。
  function slotOf(el) {
    const value = Number(el.getAttribute(SLOT_ATTR));
    return Number.isFinite(value) ? value : Infinity;
  }
  function placeInHost(host, btn) {
    const next = [...host.children].find((el) => el !== btn && el.hasAttribute(SLOT_ATTR) && slotOf(el) > SLOT);
    if (next) host.insertBefore(btn, next);
    else host.appendChild(btn);
  }
  function isPlaced(host, btn) {
    if (btn.parentElement !== host) return false;
    const slots = [...host.children].filter((el) => el.hasAttribute(SLOT_ATTR));
    if (!slots.includes(btn)) return false;
    const order = slots.map(slotOf);
    return order.every((value, i) => i === 0 || order[i - 1] <= value);
  }

  // ---- 按钮注入 ----
  function ensureButton() {
    if (disposed) return;
    const existing = findOwnButton();
    if (existing) {
      // 只在自己所属的 composer 里校位:多窗格时跟着焦点换面板同样是"乱跑"。
      const owner = existing.closest(COMPOSER_SELECTORS.join(","));
      if (owner && isVisible(owner)) {
        const host = findToolbarHost(owner);
        if (host && !isPlaced(host, existing)) placeInHost(host, existing);
        return;
      }
      existing.remove(); // 所属 composer 已不在:清掉,下面按当前 composer 重新注入
    }
    const input = findComposerInput();
    if (!input) return;
    const host = findToolbarHost(findComposerScope());
    if (!host) return;
    ensureStyles();
    const btn = document.createElement("button");
    btn.id = BUTTON_ID;
    btn.type = "button";
    btn.dataset.open = panelOpen ? "1" : "0";
    btn.setAttribute(SLOT_ATTR, String(SLOT));
    btn.title = "会话回退 / 分支(列出历史轮次,可回退或用当前模型继续)";
    btn.setAttribute("aria-label", btn.title);
    btn.setAttribute("aria-haspopup", "dialog");
    // history 图标(时钟 + 逆时针箭头):一眼读出"历史轮次 / 回退"。
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
      <path d="M3 3v5h5"/>
      <path d="M12 7v5l4 2"/></svg>`;
    // 开面板时按钮即开关:再点一次关闭(外点/ Esc 也关闭)。
    btn.addEventListener("click", () => {
      if (panelOpen) { panelCleanup?.(); return; }
      void openPanel();
    });
    placeInHost(host, btn);
  }

  // ---- 生命周期 ----
  let pollTimer = 0, mutationTimer = 0;
  const observer = new MutationObserver(() => {
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => { ensureButton(); sweepModelMarkers(); }, 200);
  });
  function start() {
    if (disposed) return;
    ensureStyles();
    ensureButton();
    sweepModelMarkers();
    pollTimer = setInterval(() => { ensureButton(); sweepModelMarkers(); }, POLL_MS);
    observer.observe(document.body, { childList: true, subtree: true });
  }
  globalThis.__zcodeSessionRewindRuntime = {
    version: VERSION,
    get disposed() { return disposed; },
    dispose() {
      if (disposed) return;
      disposed = true;
      observer.disconnect();
      clearTimeout(mutationTimer);
      clearInterval(pollTimer);
      clearTimeout(toastTimer);
      try { panelCleanup?.(); } catch {}
      for (const remove of listeners.splice(0)) remove();
      // 卸载时恢复被隐藏的标记,避免留下一块"看着像丢了内容"的界面。
      for (const el of document.querySelectorAll(`[${MARKER_HIDDEN_ATTR}="1"]`)) el.removeAttribute(MARKER_HIDDEN_ATTR);
      for (const id of [PANEL_ID, TOAST_ID, STYLE_ID]) document.getElementById(id)?.remove();
      findOwnButton()?.remove();
    },
  };
  if (document.readyState === "loading") listen(document, "DOMContentLoaded", start);
  else start();
})();