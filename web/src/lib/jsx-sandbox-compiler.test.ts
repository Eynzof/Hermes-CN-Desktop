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
});
