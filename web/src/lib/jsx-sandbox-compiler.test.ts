// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  compileJsxToSandboxHtml,
  JSX_SANDBOX_CSP,
} from "./jsx-sandbox-compiler";

describe("jsx-sandbox-compiler", () => {
  it("places strict Content-Security-Policy meta immediately after <!doctype html> with connect-src none", async () => {
    const source = `
      import React, { useState } from "react";
      export default function Counter() {
        const [count, setCount] = useState(0);
        return <button onClick={() => setCount(count + 1)}>计数：{count}</button>;
      }
    `;
    const result = await compileJsxToSandboxHtml(source, {
      title: "计数器组件",
      isTypeScript: false,
      theme: "light-modern",
    });

    expect(result.ok).toBe(true);
    expect(result.unsupportedImports).toEqual([]);
    expect(result.html.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${JSX_SANDBOX_CSP}">`)).toBe(true);
    expect(JSX_SANDBOX_CSP).toContain("connect-src 'none'");
    expect(JSX_SANDBOX_CSP).not.toContain("allow-same-origin");
    expect(result.html).toContain("React.createElement");
    expect(result.html).toContain("hermes:sandbox-console");
    expect(result.html).toContain("hermes:theme");
  });

  it("compiles TypeScript TSX syntax cleanly", async () => {
    const tsx = `
      import React from "react";
      interface Props { label: string; }
      export function Badge({ label }: Props) {
        return <div className="badge">{label}</div>;
      }
      export default function App() {
        return <Badge label="已就绪" />;
      }
    `;
    const result = await compileJsxToSandboxHtml(tsx, {
      title: "TSX 徽章",
      isTypeScript: true,
      theme: "dark-modern",
    });

    expect(result.ok).toBe(true);
    expect(result.html).not.toContain("interface Props");
    expect(result.html).toContain('data-theme="dark"');
  });

  it("reports clear Chinese error when JSX imports unsupported external packages offline", async () => {
    const source = `
      import { motion } from "framer-motion";
      export default function Hero() {
        return <motion.div>Hello</motion.div>;
      }
    `;
    const result = await compileJsxToSandboxHtml(source, {
      title: "依赖外部包",
      isTypeScript: false,
      theme: "light-modern",
    });

    expect(result.ok).toBe(false);
    expect(result.unsupportedImports).toEqual(["framer-motion"]);
    expect(result.error).toContain("framer-motion");
    expect(result.html.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy"`)).toBe(true);
    expect(result.html).toContain("framer-motion");
  });

  it("catches invalid JSX syntax errors gracefully without throwing", async () => {
    const broken = `
      export default function Broken() {
        return <div><span>未闭合标签</div>;
      }
    `;
    const result = await compileJsxToSandboxHtml(broken, {
      title: "非法代码",
      isTypeScript: true,
      theme: "light-modern",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBeTruthy();
    expect(result.html.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy"`)).toBe(true);
  });

  it("P2-3: preserves closing </SCRIPT> casing when escaping and delivers createContext values to nested child consumers", async () => {
    const source = `
      import React, { createContext, useContext } from "react";
      const ThemeCtx = createContext("fallback");
      function Label() {
        const val = useContext(ThemeCtx);
        const closingTag = "</SCRIPT>";
        return <span data-ctx={val}>值：{val}（示例 {closingTag}）</span>;
      }
      export default function App() {
        return (
          <ThemeCtx.Provider value="provided-theme">
            <Label />
          </ThemeCtx.Provider>
        );
      }
    `;
    const result = await compileJsxToSandboxHtml(source, {
      title: "Context 验证",
      isTypeScript: true,
      theme: "light-modern",
    });

    expect(result.ok).toBe(true);
    // Original uppercase </SCRIPT> is preserved in escaped form <\/SCRIPT>
    expect(result.html).toContain("<\\/SCRIPT>");

    // Execute the compiled runtime + runner scripts in a fresh sandbox root in jsdom
    const host = document.createElement("div");
    host.id = "root";
    document.body.appendChild(host);
    try {
      const scriptBlocks = Array.from(result.html.matchAll(/<script>([\s\S]*?)<\/script>/g)).map(
        (m) => m[1]!,
      );
      expect(scriptBlocks.length).toBeGreaterThanOrEqual(2);
      for (const code of scriptBlocks) {
        // eslint-disable-next-line no-new-func
        new Function(code)();
      }
      const span = host.querySelector("span[data-ctx]");
      expect(span?.getAttribute("data-ctx")).toBe("provided-theme");
      expect(span?.textContent).toBe("值：provided-theme（示例 </SCRIPT>）");
    } finally {
      host.remove();
    }
  });
});
