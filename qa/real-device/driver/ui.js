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
      const b = $(SEL.gwRestart);
      if (!b) return { ok: false, err: "no restart button" };
      const before = b.getAttribute("aria-label");
      b.click();
      const seen = [];
      const t = Date.now();
      let last = "";
      while (Date.now() - t < ms) {
        const x = UI.gwButton() || {};
        const cur = (x.label || "") + "|" + (x.error || "");
        if (cur !== last) { seen.push({ ms: Date.now() - t, label: x.label, error: x.error }); last = cur; }
        if (/已重启/.test(x.label || "")) return { ok: true, ms: Date.now() - t, before, seen };
        if (/失败|重试/.test(x.label || "") || x.error) return { ok: false, ms: Date.now() - t, before, seen };
        await S(200);
      }
      return { ok: false, timeout: true, ms: Date.now() - t, before, seen };
    },
    composerReady: () => { const c = $(SEL.composer); return !!c && !c.disabled; },
    type: (t) => { const c = $(SEL.composer); if (!c) return false; setValue(c, t); return true; },
    // send text. mode: "send" (default) | "queue" (Alt+Enter style queue while busy) | "steer" (Enter while busy)
    send: async (t, mode = "send") => {
      const c = $(SEL.composer);
      if (!c) return { ok: false, err: "no composer" };
      c.focus();
      setValue(c, t);
      await S(300);
      if (mode === "queue") {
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
      const bs = $$("button,[role=button],a").filter((b) => new RegExp(re).test(txt(b) + "|" + (b.getAttribute("aria-label") || "") + "|" + (b.title || "")) && !b.disabled);
      if (!bs[nth]) return false;
      bs[nth].click();
      await S(300);
      return true;
    },
    sessions: () => $$(SEL.sessionRow).map((e) => ({ text: txt(e).slice(0, 120), active: e.dataset.active === "true" })),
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
