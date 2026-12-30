// Clean-room JSX/TSX -> standalone sandbox HTML compiler backed by lazy-imported `sucrase`.
//
// Security invariants:
// 1. Strict `<meta http-equiv="Content-Security-Policy">` is emitted IMMEDIATELY
//    after `<!doctype html>` (before `<html>` / `<head>`) to prevent `<head>`
//    downgrade attacks.
// 2. `connect-src 'none'` forbids outbound network exfiltration, and callers
//    mount the output inside `<iframe sandbox="allow-scripts allow-forms">`
//    (strictly NO `allow-same-origin`).
// 3. Ships a compact offline React-compatible mini-runtime so standard React
//    JSX/TSX components render interactively with zero external CDN requests,
//    while clearly reporting unsupported third-party packages or syntax errors.

import type { ThemeVariant } from "@hermes/shared-ui";
import { buildArtifactThemeMessage, ARTIFACT_THEME_PRESETS } from "@/components/artifacts/artifact-theme";

export const JSX_SANDBOX_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";

const SUPPORTED_BUILTIN_PACKAGES = new Set([
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
]);

export interface CompileJsxOptions {
  title?: string;
  isTypeScript?: boolean;
  theme?: ThemeVariant | string;
}

export interface CompileJsxResult {
  ok: boolean;
  html: string;
  error?: string;
  unsupportedImports: string[];
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeScriptPayload(js: string): string {
  return js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

/**
 * Scan static ESM `import ... from "pkg"` and CommonJS `require("pkg")`
 * specifiers so unsupported offline dependencies are surfaced cleanly before
 * execution.
 */
export function detectUnsupportedJsxImports(source: string): string[] {
  const unsupported = new Set<string>();
  const patterns = [
    /\bimport\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of source.matchAll(re)) {
      const whole = match[0] ?? "";
      if (/^import\s+type\b/.test(whole)) continue;
      const spec = (match[1] ?? "").trim();
      if (!spec || SUPPORTED_BUILTIN_PACKAGES.has(spec)) continue;
      unsupported.add(spec);
    }
  }
  return Array.from(unsupported);
}

/**
 * Lightweight console error + Escape forwarder injected into inline HTML and
 * compiled JSX sandboxes. Strictly limited to top-level preview iframes
 * (`window.parent !== window && window.parent === window.top`) and forwards
 * ONLY `console.error`, `window.onerror`, and `unhandledrejection`.
 */
export function buildSandboxConsoleBridgeScript(): string {
  return (
    `<script data-hermes-console-bridge>(function(){try{` +
    `if(window.parent===window||window.parent!==window.top)return;` +
    `function fmt(v){if(v instanceof Error)return v.message||String(v);` +
    `if(typeof v==="string")return v;try{return JSON.stringify(v);}catch(_){return String(v);}}` +
    `function emit(source,msg,stack){try{window.parent.postMessage({type:"hermes:sandbox-console",level:"error",source:source,message:String(msg||"Unknown error").slice(0,2000),stack:stack?String(stack).slice(0,4000):undefined,timestamp:Date.now()},"*");}catch(_){}}` +
    `var origErr=console.error;` +
    `console.error=function(){var parts=[];for(var i=0;i<arguments.length;i++)parts.push(fmt(arguments[i]));emit("console.error",parts.join(" "));if(typeof origErr==="function")return origErr.apply(console,arguments);};` +
    `window.addEventListener("error",function(ev){emit("onerror",ev.message||(ev.error&&ev.error.message)||"Script error",ev.error&&ev.error.stack);});` +
    `window.addEventListener("unhandledrejection",function(ev){var r=ev&&ev.reason;emit("unhandledrejection",fmt(r),r&&r.stack);});` +
    `window.addEventListener("keydown",function(ev){if(ev.key==="Escape"&&!ev.isComposing&&ev.keyCode!==229){try{window.parent.postMessage({type:"hermes:sandbox-escape"},"*");}catch(_){}}});` +
    `}catch(_){}})();</script>`
  );
}

function buildThemeBridgeInline(theme: ThemeVariant | string): {
  mode: "light" | "dark";
  headHtml: string;
} {
  const message = buildArtifactThemeMessage(theme);
  const tokens = message.tokens ?? ARTIFACT_THEME_PRESETS["light-modern"].tokens;
  const safeJson = JSON.stringify(message).replace(/</g, "\\u003c");
  const headHtml =
    `<style data-hermes-jsx-base>` +
    `:root{color-scheme:${message.mode};--hermes-bg:${tokens.bg};--hermes-fg:${tokens.fg};--hermes-surface:${tokens.surface};--hermes-accent:${tokens.accent};--hermes-border:${tokens.border};}` +
    `*{box-sizing:border-box;}` +
    `html,body{margin:0;padding:0;min-height:100%;background:var(--hermes-bg);color:var(--hermes-fg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.5;}` +
    `#root{padding:16px;}` +
    `.hermes-jsx-error{margin:16px;padding:16px;border:1px solid var(--hermes-border);border-radius:8px;background:var(--hermes-surface);color:var(--hermes-fg);font-size:13px;line-height:1.6;}` +
    `.hermes-jsx-error h2{margin:0 0 8px;font-size:14px;}` +
    `.hermes-jsx-error pre{margin:8px 0 0;padding:12px;border-radius:6px;background:var(--hermes-bg);overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;white-space:pre-wrap;}` +
    `</style>` +
    `<script data-hermes-theme-bridge>(function(){try{var root=document.documentElement;` +
    `function apply(d){if(!d||typeof d!=="object")return;` +
    `root.dataset.theme=d.mode==="dark"?"dark":"light";` +
    `root.dataset.hermesTheme=String(d.theme||d.mode||"light");` +
    `root.style.colorScheme="light dark";` +
    `var t=d.tokens||{};` +
    `["bg","fg","surface","accent","border"].forEach(function(k){if(typeof t[k]==="string")root.style.setProperty("--hermes-"+k,t[k]);});}` +
    `apply(${safeJson});` +
    `window.addEventListener("message",function(ev){var d=ev&&ev.data;if(d&&d.type==="hermes:theme")apply(d);});` +
    `}catch(_){}})();</script>`;
  return { mode: message.mode, headHtml };
}

// Compact offline React-compatible runtime supporting functional components,
// hooks (useState/useEffect/useMemo/useCallback/useRef/useContext), Fragment,
// SVG elements, inline styles, and event handlers inside the strict CSP iframe.
const MINI_REACT_RUNTIME = `(function(global){
  var Fragment = Symbol.for("hermes.fragment");
  var SVG_NS = "http://www.w3.org/2000/svg";
  var SVG_TAGS = {svg:1,path:1,circle:1,rect:1,line:1,polyline:1,polygon:1,ellipse:1,g:1,text:1,tspan:1,defs:1,linearGradient:1,radialGradient:1,stop:1,clipPath:1,mask:1,use:1,symbol:1};
  var rootContainer = null;
  var rootElement = null;
  var states = new Map();
  var activePath = "";
  var hookIdx = 0;
  var pendingEffects = [];
  var rerenderQueued = false;

  function flatten(items, out){
    for(var i=0;i<items.length;i++){
      var item = items[i];
      if(Array.isArray(item)) flatten(item, out);
      else if(item !== null && item !== undefined && typeof item !== "boolean") out.push(item);
    }
    return out;
  }

  function createElement(type, props){
    var children = [];
    for(var i=2;i<arguments.length;i++) children.push(arguments[i]);
    var nextProps = props ? Object.assign({}, props) : {};
    var flat = flatten(children, []);
    if(flat.length === 1) nextProps.children = flat[0];
    else if(flat.length > 1) nextProps.children = flat;
    return { $$typeof: "hermes.el", type: type, props: nextProps };
  }

  function scheduleRender(){
    if(rerenderQueued) return;
    rerenderQueued = true;
    Promise.resolve().then(function(){
      rerenderQueued = false;
      if(rootContainer && rootElement) renderTree(rootElement, rootContainer);
    });
  }

  function getSlot(){
    var key = activePath + "#" + hookIdx;
    hookIdx += 1;
    return key;
  }

  function useState(init){
    var key = getSlot();
    if(!states.has(key)){
      states.set(key, typeof init === "function" ? init() : init);
    }
    var setState = function(next){
      var prev = states.get(key);
      var val = typeof next === "function" ? next(prev) : next;
      if(!Object.is(prev, val)){
        states.set(key, val);
        scheduleRender();
      }
    };
    return [states.get(key), setState];
  }

  function useRef(init){
    var key = getSlot();
    if(!states.has(key)) states.set(key, { current: init });
    return states.get(key);
  }

  function depsChanged(prev, next){
    if(!prev || !next || prev.length !== next.length) return true;
    for(var i=0;i<next.length;i++){ if(!Object.is(prev[i], next[i])) return true; }
    return false;
  }

  function useMemo(factory, deps){
    var key = getSlot();
    var rec = states.get(key);
    if(!rec || !deps || depsChanged(rec.deps, deps)){
      rec = { value: factory(), deps: deps };
      states.set(key, rec);
    }
    return rec.value;
  }

  function useCallback(fn, deps){
    return useMemo(function(){ return fn; }, deps);
  }

  function useEffect(effect, deps){
    var key = getSlot();
    var rec = states.get(key);
    if(!rec || !deps || depsChanged(rec.deps, deps)){
      pendingEffects.push({ key: key, effect: effect, deps: deps, cleanup: rec && rec.cleanup });
    }
  }

  function createContext(defaultValue){
    var ctx = { _current: defaultValue };
    var Provider = function(props){
      return props ? props.children : null;
    };
    Provider.$$hermesContext = ctx;
    ctx.Provider = Provider;
    return ctx;
  }

  function useContext(ctx){ return ctx ? ctx._current : undefined; }

  function applyProps(dom, props, isSvg){
    if(!props) return;
    var keys = Object.keys(props);
    for(var i=0;i<keys.length;i++){
      var k = keys[i];
      var v = props[k];
      if(k === "children" || k === "key" || v === undefined || v === null) continue;
      if(k === "ref"){
        if(typeof v === "function") v(dom);
        else if(typeof v === "object") v.current = dom;
      } else if(k === "className"){
        if(isSvg) dom.setAttribute("class", String(v));
        else dom.className = String(v);
      } else if(k === "style" && typeof v === "object"){
        var sk = Object.keys(v);
        for(var j=0;j<sk.length;j++){
          var prop = sk[j];
          var val = v[prop];
          if(val !== undefined && val !== null){
            if(prop.startsWith("--")) dom.style.setProperty(prop, String(val));
            else dom.style[prop] = typeof val === "number" && !/^(opacity|zIndex|fontWeight|lineHeight|flex|flexGrow|flexShrink|order|scale)$/.test(prop) ? val + "px" : String(val);
          }
        }
      } else if(k.startsWith("on") && typeof v === "function"){
        var evName = k.slice(2).toLowerCase();
        if(evName === "doubleclick") evName = "dblclick";
        if(evName === "change" && (dom.tagName === "INPUT" || dom.tagName === "TEXTAREA")) dom.addEventListener("input", v);
        else dom.addEventListener(evName, v);
      } else if(k === "dangerouslySetInnerHTML" && v && typeof v.__html === "string"){
        dom.innerHTML = v.__html;
      } else if(typeof v === "boolean"){
        if(v) dom.setAttribute(k, "");
        if(!isSvg && k in dom) dom[k] = v;
      } else {
        if(!isSvg && (k === "value" || k === "checked")) dom[k] = v;
        dom.setAttribute(k === "htmlFor" ? "for" : k, String(v));
      }
    }
  }

  function mountNode(vnode, path, inSvg){
    if(vnode === null || vnode === undefined || typeof vnode === "boolean") return document.createTextNode("");
    if(typeof vnode === "string" || typeof vnode === "number") return document.createTextNode(String(vnode));
    if(Array.isArray(vnode)){
      var frag = document.createDocumentFragment();
      for(var i=0;i<vnode.length;i++) frag.appendChild(mountNode(vnode[i], path + "." + i, inSvg));
      return frag;
    }
    if(vnode.type === Fragment){
      return mountNode(vnode.props ? vnode.props.children : null, path + ".f", inSvg);
    }
    if(typeof vnode.type === "function" && vnode.type.$$hermesContext){
      var ctxObj = vnode.type.$$hermesContext;
      var prevCtx = ctxObj._current;
      ctxObj._current = vnode.props ? vnode.props.value : undefined;
      try {
        return mountNode(vnode.props ? vnode.props.children : null, path + ".p", inSvg);
      } finally {
        ctxObj._current = prevCtx;
      }
    }
    if(typeof vnode.type === "function"){
      var prevPath = activePath;
      var prevIdx = hookIdx;
      activePath = path + ":" + (vnode.type.name || "Fn");
      hookIdx = 0;
      var rendered = vnode.type(vnode.props || {});
      activePath = prevPath;
      hookIdx = prevIdx;
      return mountNode(rendered, path + ".c", inSvg);
    }
    var isSvg = inSvg || Boolean(SVG_TAGS[vnode.type]);
    var el = isSvg ? document.createElementNS(SVG_NS, vnode.type) : document.createElement(vnode.type);
    applyProps(el, vnode.props, isSvg);
    if(vnode.props && vnode.props.children !== undefined){
      el.appendChild(mountNode(vnode.props.children, path + ".k", isSvg));
    }
    return el;
  }

  function renderTree(el, container){
    rootElement = el;
    rootContainer = container;
    pendingEffects = [];
    var dom = mountNode(el, "0", false);
    container.innerHTML = "";
    container.appendChild(dom);
    var effects = pendingEffects.slice();
    pendingEffects = [];
    for(var i=0;i<effects.length;i++){
      var item = effects[i];
      if(typeof item.cleanup === "function"){ try{ item.cleanup(); }catch(_){} }
      var nextCleanup = item.effect();
      states.set(item.key, { deps: item.deps, cleanup: typeof nextCleanup === "function" ? nextCleanup : undefined });
    }
  }

  var React = {
    Fragment: Fragment,
    createElement: createElement,
    useState: useState,
    useEffect: useEffect,
    useLayoutEffect: useEffect,
    useMemo: useMemo,
    useCallback: useCallback,
    useRef: useRef,
    createContext: createContext,
    useContext: useContext,
    memo: function(c){ return c; },
    forwardRef: function(c){ return c; },
    StrictMode: Fragment,
    default: null
  };
  React.default = React;

  var ReactDOM = {
    createRoot: function(container){
      return {
        render: function(el){ renderTree(el, container); },
        unmount: function(){ container.innerHTML = ""; }
      };
    },
    render: function(el, container){ renderTree(el, container); }
  };

  global.__HERMES_REACT__ = React;
  global.__HERMES_REACT_DOM__ = ReactDOM;
})(window);`;

function buildErrorHtml(title: string, heading: string, detail: string, theme: ThemeVariant | string): string {
  const { mode, headHtml } = buildThemeBridgeInline(theme);
  const consoleBridge = buildSandboxConsoleBridgeScript();
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${JSX_SANDBOX_CSP}">` +
    `<html lang="zh-CN" data-theme="${mode}"><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title>` +
    `${headHtml}${consoleBridge}</head><body>` +
    `<div class="hermes-jsx-error"><h2>${escapeHtmlText(heading)}</h2><pre>${escapeHtmlText(detail)}</pre></div>` +
    `</body></html>`
  );
}

/**
 * Compile a JSX / TSX component snippet via lazy-imported `sucrase` into a
 * self-contained, CSP-hardened offline sandbox HTML document.
 */
export async function compileJsxToSandboxHtml(
  source: string,
  options?: CompileJsxOptions,
): Promise<CompileJsxResult> {
  const title = options?.title?.trim() || "JSX 组件预览";
  const theme = options?.theme ?? "light-modern";
  const isTypeScript = options?.isTypeScript ?? true;
  const unsupportedImports = detectUnsupportedJsxImports(source);

  if (unsupportedImports.length > 0) {
    const error =
      `当前离线沙箱暂不支持外部依赖：${unsupportedImports.join("、")}。` +
      `请改用内置 React（react / react-dom）或将依赖代码内联后再预览。`;
    return {
      ok: false,
      error,
      unsupportedImports,
      html: buildErrorHtml(title, "缺少离线沙箱不支持的外部依赖", error, theme),
    };
  }

  let compiledCode: string;
  try {
    const sucrase = await import("sucrase");
    const transformed = sucrase.transform(source, {
      transforms: isTypeScript ? ["typescript", "jsx", "imports"] : ["jsx", "imports"],
      jsxRuntime: "classic",
      jsxPragma: "React.createElement",
      jsxFragmentPragma: "React.Fragment",
      production: true,
    });
    compiledCode = transformed.code;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const error = `JSX / TSX 编译失败：${message}`;
    return {
      ok: false,
      error,
      unsupportedImports: [],
      html: buildErrorHtml(title, "JSX / TSX 编译失败", error, theme),
    };
  }

  const { mode, headHtml } = buildThemeBridgeInline(theme);
  const consoleBridge = buildSandboxConsoleBridgeScript();
  const safeCompiled = escapeScriptPayload(compiledCode);

  const runnerScript = `(function(){
  var React = window.__HERMES_REACT__;
  var ReactDOM = window.__HERMES_REACT_DOM__;
  var exports = {};
  var module = { exports: exports };
  function require(spec){
    if(spec === "react") return React;
    if(spec === "react-dom" || spec === "react-dom/client") return ReactDOM;
    if(spec === "react/jsx-runtime" || spec === "react/jsx-dev-runtime"){
      return { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment };
    }
    throw new Error("当前离线沙箱暂不支持外部包：" + spec);
  }
  function showRuntimeError(err){
    var msg = err && err.message ? err.message : String(err);
    console.error("JSX 运行时错误: " + msg);
    var root = document.getElementById("root");
    if(root){
      root.innerHTML = "";
      var box = document.createElement("div");
      box.className = "hermes-jsx-error";
      var h = document.createElement("h2");
      h.textContent = "组件运行出错";
      var pre = document.createElement("pre");
      pre.textContent = msg;
      box.appendChild(h);
      box.appendChild(pre);
      root.appendChild(box);
    }
  }
  try{
    (function(exports, require, module, React, ReactDOM){
${safeCompiled}
    })(exports, require, module, React, ReactDOM);
    var rootEl = document.getElementById("root");
    if(rootEl && rootEl.childNodes.length === 0){
      var exp = module.exports || exports;
      var Candidate = (exp && exp.default) || (exp && (exp.App || exp.Demo || exp.Page || exp.Component)) || (typeof exp === "function" ? exp : null);
      if(!Candidate && exp && typeof exp === "object"){
        var keys = Object.keys(exp);
        for(var i=0;i<keys.length;i++){
          if(typeof exp[keys[i]] === "function"){ Candidate = exp[keys[i]]; break; }
        }
      }
      if(typeof Candidate === "function"){
        ReactDOM.createRoot(rootEl).render(React.createElement(Candidate, null));
      } else if(Candidate && Candidate.$$typeof === "hermes.el"){
        ReactDOM.createRoot(rootEl).render(Candidate);
      } else {
        throw new Error("未检测到可渲染的 React 组件导出（请使用 export default function App() { ... }）。");
      }
    }
  } catch(err){
    showRuntimeError(err);
  }
})();`;

  const html =
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="${JSX_SANDBOX_CSP}">` +
    `<html lang="zh-CN" data-theme="${mode}"><head><meta charset="utf-8"><title>${escapeHtmlText(title)}</title>` +
    `${headHtml}${consoleBridge}</head><body><div id="root"></div>` +
    `<script>${escapeScriptPayload(MINI_REACT_RUNTIME)}</script>` +
    `<script>${runnerScript}</script></body></html>`;

  return {
    ok: true,
    html,
    unsupportedImports: [],
  };
}
