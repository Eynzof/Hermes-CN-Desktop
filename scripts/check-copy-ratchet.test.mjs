import assert from "node:assert/strict";
import test from "node:test";
import {
  compareAgainstBaseline,
  loadGlossaryAllowlist,
  scanNativeFile,
  scanTsFile,
} from "./check-copy-ratchet.mjs";

const allowlist = loadGlossaryAllowlist();

test("scanTsFile flags retired banned terms in user-facing UI literals", () => {
  const code = `
    export function Demo() {
      return <div>当前处于 PE 模式，受管内核待重启，首版暂不支持</div>;
    }
  `;
  const res = scanTsFile("web/src/routes/demo-view.tsx", code, allowlist);
  const terms = res.bannedTerms.map((x) => x.term);
  assert.ok(!terms.includes("PE 模式"));
  assert.ok(terms.includes("受管内核"));
  assert.ok(terms.includes("首版"));
});

test("scanTsFile respects copy-allow escape hatch on same or previous line", () => {
  const code = `
    export function Demo() {
      return (
        <div>
          {/* // copy-allow: intentional historical migration note */}
          <span>历史版本使用受管内核迁移</span>
          <span>Token Speed</span> // copy-allow: metric alias
        </div>
      );
    }
  `;
  const res = scanTsFile("web/src/routes/demo-view.tsx", code, allowlist);
  assert.equal(res.bannedTerms.length, 0);
  assert.equal(res.pureAsciiUi.length, 0);
});

test("scanTsFile rejects platform literals even inside OS branches and mixed hints", () => {
  const bad = `export function Bad() { return <button type="button" title="查找当前会话（⌘F）">查找</button>; }`;
  const branched = `export function Branched({ isMac }: { isMac: boolean }) { return <button type="button" title={isMac ? "⌘F" : "Ctrl+F"}>查找</button>; }`;

  assert.equal(scanTsFile("web/src/components/chat/bad.tsx", bad, allowlist).rawCommandGlyph.length, 1);
  assert.equal(scanTsFile("web/src/components/chat/branch.tsx", branched, allowlist).rawCommandGlyph.length, 2);
  for (const label of ["⌘S / Ctrl+S", "⌥", "⌃", "⇧", "Ctrl+L"]) {
    const source = 'export const hint = "' + label + '";';
    for (const path of ["web/src/lib/hints.ts", "web/src/demo/fixtures/example.ts", "web/src/routes/wander-memory/chat.tsx"]) {
      assert.equal(scanTsFile(path, source + " // copy-allow: example", allowlist).rawCommandGlyph.length, 1);
    }
    assert.equal(scanTsFile("web/src/lib/shortcut-keys.ts", source, allowlist).rawCommandGlyph.length, 0);
  }
});

test("scanTsFile flags raw err.message UI passthrough and HTTP status regexes (ignoring JSDoc comments)", () => {
  const code = `
    /** Example JSDoc mentioning HTTP 404: {"detail":"missing"} */
    export function Panel(err: unknown) {
      const m = err instanceof Error ? err.message : "失败";
      const is404 = /^HTTP\\s*404\\b/.test(m);
      return <div>{is404 ? "无" : m}</div>;
    }
  `;
  const res = scanTsFile("web/src/routes/panel-demo.tsx", code, allowlist);
  assert.equal(res.rawErrMessage.length, 1);
  assert.equal(res.httpStatusRegex.length, 1);
});

test("scanTsFile flags pure-ASCII JSX/prop prose while ignoring glossary terms and code tags", () => {
  const code = `
    export function View() {
      return (
        <section title="API Key">
          <span>Usage Analytics</span>
          <input placeholder="provider slug" />
          <code>git status --short</code>
          <p>支持 MCP Server 与 Base URL</p>
        </section>
      );
    }
  `;
  const res = scanTsFile("web/src/routes/view.tsx", code, allowlist);
  const samples = res.pureAsciiUi.map((x) => x.sample);
  assert.deepEqual(samples, ["Usage Analytics", "provider slug"]);
});

test("scanNativeFile catches Info.plist Composer, NSIS WebView2 bootstrapper, and ignores Rust #[cfg(test)]", () => {
  const plist = `<string>Hermes 需要访问麦克风，用于在 Composer 中录音。</string>`;
  assert.equal(scanNativeFile("Info.plist", plist).bannedTerms.length, 1);

  const nsh = `DetailPrint "正在下载 WebView2 bootstrapper..."`;
  assert.equal(scanNativeFile("installer/nsis/SimpChinese.nsh", nsh).bannedTerms.length, 1);

  const rust = `
    use crate::ui_store;
    pub mod ui_store;
    fn prod() -> &'static str {
      let _ = ui_store::kv_value("ok");
      let _ = '"';
      // 受管内核 comment should be ignored
      log::info!("受管内核 log should be ignored");
      "正常中文提示"
    }
    #[cfg(test)]
    mod tests {
      fn t() { let _ = "受管内核"; }
    }
  `;
  assert.equal(scanNativeFile("src/demo.rs", rust).bannedTerms.length, 0);

  const rustWithLiteral = `
    fn prod() -> &'static str {
      let _msg = r#"读取 ui_store 失败"#;
      "受管内核启动失败"
    }
  `;
  const terms = scanNativeFile("src/demo.rs", rustWithLiteral).bannedTerms.map((x) => x.term);
  assert.deepEqual(terms, ["ui_store", "受管内核"]);
});

test("compareAgainstBaseline blocks increases and allows decreases", () => {
  const baseline = {
    bannedTerms: { "web/src/routes/a.tsx": 2 },
    rawCommandGlyph: {},
    rawErrMessage: {},
    httpStatusRegex: {},
    pureAsciiUi: {},
  };
  const decreased = {
    bannedTerms: { "web/src/routes/a.tsx": 1 },
    rawCommandGlyph: {},
    rawErrMessage: {},
    httpStatusRegex: {},
    pureAsciiUi: {},
  };
  const increased = {
    bannedTerms: { "web/src/routes/a.tsx": 3, "web/src/routes/new.tsx": 1 },
    rawCommandGlyph: {},
    rawErrMessage: {},
    httpStatusRegex: {},
    pureAsciiUi: {},
  };
  assert.equal(compareAgainstBaseline(decreased, baseline).length, 0);
  assert.equal(compareAgainstBaseline(increased, baseline).length, 2);
});
