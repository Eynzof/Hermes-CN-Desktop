// Page-side action library. Loaded once per page as window.__rdqaUI.
// All selectors live in SEL; prefer aria-label / data-* over visible text and CSS-module class names.
(() => {
  // always redefine: the library is small and selectors may change between calls
  const SEL = {
    composer: 'textarea[aria-label="输入消息"]',
    send: 'button[aria-label="发送消息"],button[aria-label="立即发送"]',
    queueSend: 'button[aria-label="排队发送"]',
    stop: 'button[aria-label="停止回复"]',
    row: '[data-role]',
    userRow: '[class*=messageRow][data-role=user]',
    asstRow: '[class*=messageRow][data-role=assistant]',
    toolCard: '[class*=toolCard][data-status],[class*=toolActivity][data-status]',
    toolName: '[class*=toolName]',
    reasoning: '[class*=reasoning]',
    thinking: '[class*=thinkingLabel]',
    approvalCard: '[class*=approvalCard]',
    approve: '[class*=approvalApprove]',
    deny: '[class*=approvalDeny]',
    clarifyForm: 'form[aria-label="补充信息"]',
    clarifyText: 'textarea[aria-label="补充回答"]',
    clarifyChoices: '[class*=clarificationChoices] label',
    sessionRow: '[class*=sessionRow][role=button]',
    convRow: '[class*=convRow]',
    convMenu: 'button[aria-label="对话操作"]',
    dialog: '[role=dialog],[role=alertdialog]',
    reasoningBlock: '[class*=reasoning]:has(> button)',
    statusBar: 'footer[aria-label="运行状态"]',
    gwRestart: 'footer[aria-label="运行状态"] [class*=restartButton]',
    gwError: 'footer[aria-label="运行状态"] [role=alert]',
  };
  const S = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (q, r = document) => r.querySelector(q);
  const $$ = (q, r = document) => [...r.querySelectorAll(q)];
  const txt = (e) => (e ? (e.innerText || "").trim() : "");
  const setValue = (el, v) => {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const busy = () => !!$(SEL.stop);
  const rows = (role) => $$(role === "user" ? SEL.userRow : SEL.asstRow);
  const until = async (fn, ms, step = 250) => {
    const t = Date.now();
    while (Date.now() - t < ms) {
      try { const v = await fn(); if (v) return { ok: true, ms: Date.now() - t, v }; } catch (_) {}
      await S(step);
    }
    return { ok: false, ms: Date.now() - t };
  };
  const UI = {
    v: 3, SEL,
    text: () => document.body.innerText,
    href: () => location.href,
    path: () => location.pathname + location.hash,
    busy,
    // desktop uses HashRouter: routes live in location.hash ("#/cron")
    go: async (path) => {
      location.hash = "#" + path;
      await S(800);
      return location.hash;
    },
    reload: () => { setTimeout(() => location.reload(), 50); return true; },
    footer: () => txt($(SEL.statusBar)),
    gwButton: () => { const b = $(SEL.gwRestart); return b ? { label: b.getAttribute("aria-label"), busy: b.getAttribute("aria-busy"), disabled: !!b.disabled, error: txt($(SEL.gwError)) } : null; },
    // click the status-bar restart button, follow its label until success/error
    gwRestart: async (ms = 90000) => {
      // the button keeps its "已重启" label (and may be inert) for a while after a restart: wait until it is idle,
      // and count "已重启" as this click's result only after the label has moved on from what it was
      const idle = (x) => x && !x.disabled && x.busy !== "true" && !/已重启|重启中|正在/.test(x.label || "");
      const w0 = Date.now();
      while (Date.now() - w0 < 20000 && !idle(UI.gwButton())) await S(250);
      const b = $(SEL.gwRestart);
      if (!b) return { ok: false, err: "no restart button" };
      const before = b.getAttribute("aria-label");
      const waited = Date.now() - w0;
      b.click();
      const seen = [];
      const t = Date.now();
      let last = "", moved = false;
      while (Date.now() - t < ms) {
        const x = UI.gwButton() || {};
        const cur = (x.label || "") + "|" + (x.error || "");
        if (cur !== last) { seen.push({ ms: Date.now() - t, label: x.label, error: x.error }); last = cur; }
        if ((x.label || "") !== (before || "") || x.busy === "true") moved = true;
        if (moved && /已重启/.test(x.label || "")) return { ok: true, ms: Date.now() - t, before, waited, seen };
        if (/失败|重试/.test(x.label || "") || x.error) return { ok: false, ms: Date.now() - t, before, waited, seen };
        await S(200);
      }
      return { ok: false, timeout: true, ms: Date.now() - t, before, waited, seen };
    },
    composerReady: () => { const c = $(SEL.composer); return !!c && !c.disabled; },
    type: (t) => { const c = $(SEL.composer); if (!c) return false; setValue(c, t); return true; },
    // send text. mode: "send" (default, clicks the send button) | "queue" (queue button / Alt+Enter while busy)
    // | "steer" (the send button while busy) | "enter" (a plain Enter key in the composer, whatever it does now)
    send: async (t, mode = "send") => {
      const c = $(SEL.composer);
      if (!c) return { ok: false, err: "no composer" };
      c.focus();
      setValue(c, t);
      await S(300);
      if (mode === "enter") {
        c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
        return { ok: true, via: "enter" };
      }
      if (mode === "queue") {
        const q = $$(SEL.queueSend).filter((x) => !x.disabled).pop();
        if (q) { q.click(); return { ok: true, via: q.getAttribute("aria-label") }; }
        c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", altKey: true, bubbles: true }));
        return { ok: true, via: "alt+enter" };
      }
      const b = $$(SEL.send).filter((x) => !x.disabled).pop();
      if (b) { b.click(); return { ok: true, via: b.getAttribute("aria-label") }; }
      c.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
      return { ok: true, via: "enter" };
    },
    stop: () => { const b = $(SEL.stop); if (b) b.click(); return !!b; },
    messages: () => $$(SEL.row).filter((e) => /messageRow/.test(e.className)).map((e) => ({ role: e.dataset.role, text: txt(e).slice(0, 4000) })),
    assistantTexts: () => rows("assistant").map((e) => txt(e)),
    // the answer text only (no name, reasoning, actions)
    assistantBodies: () => rows("assistant").map((e) => $$("[class*=messageText],[class*=turnText]", e).map(txt).join("\n")),
    userTexts: () => rows("user").map((e) => txt(e)),
    // wait until an assistant row contains `marker` (or any new assistant text if marker empty) and the turn is idle
    waitReply: async (marker, ms = 180000, idle = true) => {
      const r = await until(() => {
        const hit = rows("assistant").some((e) => !marker || txt(e).includes(marker));
        return hit && (!idle || !busy());
      }, ms, 300);
      const a = rows("assistant");
      return { ok: r.ok, ms: r.ms, busy: busy(), count: a.length, last: txt(a[a.length - 1]).slice(0, 2000) };
    },
    waitIdle: async (ms = 180000) => until(() => !busy(), ms, 300),
    // wait until there are at least n assistant bubbles and the turn is idle
    waitCount: async (n, ms = 180000) => {
      const r = await until(() => rows("assistant").length >= n && !busy(), ms, 300);
      const a = rows("assistant");
      return { ok: r.ok, ms: r.ms, count: a.length, last: txt(a[a.length - 1]).slice(0, 2000) };
    },
    waitBusy: async (ms = 20000) => until(() => busy(), ms, 100),
    tools: () => $$(SEL.toolCard).map((e) => ({ name: txt($(SEL.toolName, e)), status: e.dataset.status || "", text: txt(e).slice(0, 300) })),
    reasoning: () => $$(SEL.reasoning).map((e) => txt(e).slice(0, 300)),
    approval: () => { const c = $(SEL.approvalCard); if (!c || c.matches(SEL.clarifyForm)) return null; return { text: txt(c).slice(0, 1000) }; },
    approve: () => { const b = $(SEL.approve); if (b && !b.closest(SEL.clarifyForm)) { b.click(); return true; } return false; },
    deny: () => { const b = $(SEL.deny); if (b) { b.click(); return true; } return false; },
    waitApproval: async (ms = 120000) => { const r = await until(() => UI.approval(), ms); return { ok: r.ok, ms: r.ms, card: UI.approval() }; },
    clarify: () => {
      const f = $(SEL.clarifyForm);
      if (!f) return null;
      return { text: txt(f).slice(0, 800), choices: $$(SEL.clarifyChoices, f).map((b) => txt(b)) };
    },
    waitClarify: async (ms = 120000) => { const r = await until(() => UI.clarify(), ms); return { ok: r.ok, ms: r.ms, card: UI.clarify() }; },
    clarifyAnswer: async (choice, freeText) => {
      const f = $(SEL.clarifyForm);
      if (!f) return { ok: false, err: "no clarify form" };
      if (choice !== undefined && choice !== null) {
        const bs = $$(SEL.clarifyChoices, f);
        const b = typeof choice === "number" ? bs[choice] : bs.find((x) => txt(x).includes(choice));
        if (!b) return { ok: false, err: "choice not found", choices: bs.map(txt) };
        b.click();
        await S(300);
      }
      if (freeText) { const t = $(SEL.clarifyText, f); if (t) setValue(t, freeText); await S(200); }
      const still = $(SEL.clarifyForm);
      if (still) {
        const sub = $$("button[type=submit]", still).find((x) => !x.disabled);
        if (sub) sub.click();
      }
      return { ok: true };
    },
    buttons: (re) => $$("button,[role=button]").filter((b) => new RegExp(re).test(txt(b) + "|" + (b.getAttribute("aria-label") || "") + "|" + (b.title || ""))).map((b) => ({ text: txt(b).slice(0, 60), aria: b.getAttribute("aria-label"), disabled: !!b.disabled })),
    click: async (re, nth = 0) => {
      const r = new RegExp(re);
      const bs = $$("button,[role=button],a").filter((b) => !b.disabled && [txt(b), b.getAttribute("aria-label") || "", b.title || ""].some((x) => x && r.test(x)));
      if (!bs[nth]) return false;
      bs[nth].click();
      await S(300);
      return true;
    },
    sessions: () => $$(SEL.sessionRow).map((e) => ({ text: txt(e).slice(0, 120), active: e.dataset.active === "true" })),
    // click the sidebar row whose text contains `match` (routes to #/tasks/<persistent id>)
    openSession: async (match) => {
      const r = $$(SEL.sessionRow).find((e) => txt(e).includes(match));
      if (!r) return false;
      r.click();
      await S(800);
      return location.hash;
    },
    // menus and dialogs
    menuItem: async (re) => {
      const m = $$("[role=menuitem]").find((e) => new RegExp(re).test(txt(e)));
      if (!m) return false;
      m.click();
      await S(300);
      return true;
    },
    dialog: () => {
      const d = $(SEL.dialog);
      return d ? { text: txt(d).slice(0, 800), inputs: $$("input,textarea", d).map((i) => i.value), buttons: $$("button", d).map((b) => txt(b)) } : null;
    },
    dialogFill: async (v, i = 0) => {
      const d = $(SEL.dialog);
      const el = d && $$("input,textarea", d)[i];
      if (!el) return false;
      el.focus();
      setValue(el, v);
      await S(200);
      return true;
    },
    dialogClick: async (re) => {
      const d = $(SEL.dialog);
      const m = (x) => new RegExp(re).test(txt(x)) || new RegExp(re).test(x.getAttribute("aria-label") || "");
      const b = d && $$("button", d).find(m);
      if (!b || b.disabled) return false;
      b.click();
      await S(500);
      return true;
    },
    // fill the visible input/textarea (inside the open dialog if any) whose placeholder or aria-label matches
    fillBy: async (re, v) => {
      const root = $(SEL.dialog) || document;
      const el = $$("input,textarea", root).find((x) => x.offsetParent && new RegExp(re).test((x.placeholder || "") + "|" + (x.getAttribute("aria-label") || "")));
      if (!el) return false;
      el.focus();
      setValue(el, v);
      await S(150);
      return true;
    },
    // click the button `btn` (CSS) inside the first element matching `row` (CSS) whose text contains `match`
    rowButton: async (row, match, btn) => {
      const r = $$(row).find((e) => txt(e).includes(match));
      if (!r) return { ok: false, err: "row not found" };
      const b = $(btn, r);
      if (!b) return { ok: false, err: "button not found" };
      b.click();
      await S(400);
      return { ok: true };
    },
    // choose an option of a native <select> by its aria-label
    selectBy: async (label, value) => {
      const el = $$("select").find((x) => x.getAttribute("aria-label") === label);
      if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
      await S(200);
      return el.value === value;
    },
    // history page (#/history)
    convRows: () => $$(SEL.convRow).map((e) => ({ text: txt(e).slice(0, 200), status: e.dataset.status || "" })),
    convAction: async (match, item) => {
      const r = $$(SEL.convRow).find((e) => txt(e).includes(match));
      if (!r) return { ok: false, err: "row not found" };
      const b = $(SEL.convMenu, r);
      if (!b) return { ok: false, err: "no menu button" };
      b.click();
      await S(400);
      return { ok: await UI.menuItem("^" + item + "$") };
    },
    // type into the first visible input whose placeholder matches
    search: async (v, re = "搜索") => {
      const i = $$("input").find((x) => x.offsetParent && new RegExp(re).test(x.placeholder || ""));
      if (!i) return false;
      i.focus();
      setValue(i, v);
      await S(800);
      return true;
    },
    // 设置 → 常规 → 危险命令审批模式: each radio's label, its badges (默认 / 当前 / 保存中…) and checked state
    approvalModes: () => {
      const g = $$("[role=radiogroup]").find((e) => e.getAttribute("aria-label") === "危险命令审批模式");
      if (!g) return null;
      return $$("[role=radio]", g).map((r) => {
        const title = $("[class*=approvalModeOptionTitle]", r) || r;
        const badges = $$("[class*=approvalModeBadge]", title).map(txt);
        let label = txt(title);
        for (const b of badges) label = label.replace(b, "");
        return { label: label.trim(), badges, checked: r.getAttribute("aria-checked") === "true", disabled: !!r.disabled };
      });
    },
    // 配置页: the <select> in the row whose key line ends with `key` (e.g. "approvals.mode"); selected text and options
    configSelect: (key) => {
      const leaf = $$("main *").find((e) => e.children.length === 0 && txt(e).endsWith(key));
      let row = leaf;
      for (let k = 0; k < 6 && row; k++) {
        row = row.parentElement;
        const sel = row && $("select", row);
        if (sel) {
          const opts = [...sel.options].map((o) => ({ value: o.value, text: o.text }));
          return { value: sel.value, text: (sel.selectedOptions[0] || {}).text || "", options: opts };
        }
      }
      return null;
    },
    // settings rows: <label text> ... <button>option</button>
    settingRadio: async (label, option) => {
      const lab = $$("main *").find((e) => e.children.length === 0 && txt(e) === label);
      if (!lab) return { ok: false, err: "label not found" };
      let row = lab;
      for (let k = 0; k < 6 && row; k++) {
        row = row.parentElement;
        const b = row && $$("button", row).find((x) => txt(x) === option);
        if (b) { b.click(); await S(400); return { ok: true, active: b.dataset.active }; }
      }
      return { ok: false, err: "option not found" };
    },
    reasoningBlocks: () => $$(SEL.reasoningBlock).map((e) => {
      const b = $("button", e);
      return { label: txt(b), open: b.dataset.open === "true", body: txt($("pre", e)).slice(0, 500) };
    }),
    toggleReasoning: async (i = -1) => {
      const bs = $$(SEL.reasoningBlock).map((e) => $("button", e));
      const b = bs.at(i);
      if (!b) return null;
      b.click();
      await S(300);
      return b.dataset.open === "true";
    },
    // session currently shown (#/tasks/<id>)
    sessionId: () => { const m = location.hash.match(/#\/tasks\/([^/?]+)/); return m ? m[1] : null; },
    errors: () => (window.__rdqa ? window.__rdqa.errors.slice(-50) : []),
    logs: (n = 100) => (window.__rdqa ? window.__rdqa.logs.slice(-n) : []),
    api: async (path, method = "GET", body) => {
      const r = await window.__TAURI_INTERNALS__.invoke("api_request", { input: { path, method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined } });
      let j; try { j = JSON.parse(r.body); } catch (_) { j = r.body; }
      return { status: r.status, json: j };
    },
    invoke: (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args || {}),
  };
  window.__rdqaUI = UI;
})();
