import type { ReviewFile } from "@/lib/runtime";

export const DEMO_WORKSPACE_ROOT = "/demo/workspace/Hermes-CN-Desktop";

/** 320x180 crisp offline PNG representing a rough poster draft for Vision critique. */
export const DEMO_REF_POSTER_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAAC+klEQVR42u3dIQ6CYBjHYU9sMjujB/AMnsBAIjlnIhhIJgIF52bR2YwGCYLC9zqf7TnBf++vfYPJ6XwBftTEBCBgQMCAgEHAgIABAQMdAj6URyCIPgFfb3cgOQGDgAEBAwIGAQsYBAxED3ixXPGH9CNgBIyAEbCABYyABYyAETACRsAIWMACRsACRsAIGAEjYAQsYAELGAEjYASMgAUsYAQsYASMgBEwAkbAAvZJHRAwIGAQsIBBwICAgfEDXhcljEy9AkbAAhYwAhYwCFjACFjAAkbAAgYBCxgELGAELGABI2BPKQEBg4AFDAIGBAwIGAQsYBAwEDng7b6AVhoTMAJGwAhYwAJGwAJGwAgYAQtYwAhYwCBgDzkAAYOABQwCBgQMCBgEbDsQMCBgELCAQcCAgIGxAq7qhqpuXve1icUGXUzAztFiArasc7SYgJ2jxWwiYOdoMQEL2DlaTMDOEYsJ2DlaDAE7R4sJWMDO0WICdo5YTMDO0WICFrBztJiAjescLSZg52gxBOwcLSZgATtHiwnYOWIxATtHi1lMwM7RYgI2unO0mICdo8UsJmDnaDEBC9g5WkzAxrWMxQTsHC2GgJ2jxQQsYOdoMQE7RywmYOdoMYsJ2DlaTMBGd44WE7BztJjFBOwcLSZgATtHiwnYOVrGYgJ2jhZDwM7RYgIWsHO0mICdIxYTsHO0mIAF7BwtJmCco8UE7BwtZhYBO0eLCVjAztFiAnaOWEzAztFiCNg5WkzAAnaOFhOwc7SYxQTsHC0mYAE7R4sJ2LiWsZiAnaPFELBztJiA3wgYSELAIGBAwICAYUDT2TwhAcOnAW+yPAkBg4AFjIAFDAIWMAhYwCBgELCAQcACBgELGAQMAhYwCFjAIOCnLN8RnPAELGABI2AELGABI2ABC1jACFghAhawgBGwgAWMgAXsIQcIGAQsYBCwgEHAAkbAAgYBCxgELGAQMAhYwBA7YL8XBb6gZ8BAEJ0DBuITMAgYEDAgYBAwIGBAwECLB7zS/m0NVNa1AAAAAElFTkSuQmCC";

/** 320x180 crisp offline PNG representing the refined launch cover artwork from Image Gen. */
export const DEMO_LAUNCH_COVER_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAAD4klEQVR42u3dIUs7YQDHcV+EWBxThogOXFmxKWK8vGRYMCwYjL6AvQQxy0Aw+xoWjAaTGE0GkxiWDMI4pig379nuuecD3+QffsjdPjh8/vNWVtfWg9Zste3btx+oFYDt2wfYDbBvH2D79u0DbN8+wC6QffsAuwH27QNs3759gO3bB9gNsG8fYPv27QNs3z7ALpB9+wC7AfbtA2zfvn2A7dsHeKb9g0xSoBYBuLGxLan0AJYABlgCWBLAEsAASwADLAEsCWAJYIAlgCUBLAEMsAQwwBLAksIBbrbahSoK+PX2qDZ5hc3XXvcw2YoCLuox+E9ggAVwxG+hARbAAFca8On5cOkBDDDAAAMMMMAA/wX47aw/Lf/1/NXOf70zHk0DGGCAAQYYYIABBhhggAEG2DGSX2IBDDDAAAMMsACuCWAJYIAFMMAAaxllvcHWbjfBst4AYAEMMMACGGCABTDAAhhggAUwwABr8YAbmzv/rNy1sgJYAAMMsAAGGGABnDrg94+JahbAAAtggAEWwAADLIABBhhggAEWwAADLIDn64c/pQSwAAY4yucDe7kDDHDEzwf2cgcYYG+hBXAlAOefEfEVwAIYYIAFMMAAC2CAAQa4uoD7N5OZAAYYYIB9oF8+0A8wwAIYYIAFMMACGGCABTDAAAtggIt8T49PL1pwAP/ODGCAAQYYYAEMMMACGGCAAQYYYIABBhhgAQwwwAADDDDAAAMMsAAGGGAB7NEqAAMMMMASwAALYIABVqqAKxvAAhhggAUwwAAL4MoBDv18YAngiJ8PLAHsLbQAdowEsAAGuND3dHl9p0gDGGCAAQYYYAEMMMACGGCAAQYYYAEMsGMkOUb6/q/3D88LCGABDDDAAhhggAUwwBLAAAtggB0jOezxYQbHSAADDDDAAhhggAUwwAADDDDAAAMMsGMkOUYqF/DF8KrEABbAAAMsgAEGWAADLAEMsAAGGGAB7BgJYAEMsAQwwAIYYM8HFsAxAfZ8YAHsLTTAihlwZzwKFMACGOB4AIe7lMsNS4ABBhhggAEGGGCAAQYYYIBTB3ycnVQqx0iOkQAGGGCAAQYYYIABBhhggAEGGGCAAQYYYIBTA5xIAAMMMMAA+48cAAMMMMAAAwwwwAADDHBUgJPNB/qlVAJYAhhgCWBJAEsAAywBDLAEsCSAJYABlgCWBLAEsOcDS5EC9nxgyVtogKW6ApYUqOCAi9Zste3btx8ogO3bB9gNsG8fYPv27QNs3z7ALpB9+wC7AfbtA2zfvn2A7dsH2A2wbx9g+/btA2zfPsAukH37ALsB9u0DbN++fYDt26/9/icTLRlxovUxLgAAAABJRU5ErkJggg==";

export const DEMO_REF_POSTER_DATA_URL = `data:image/png;base64,${DEMO_REF_POSTER_PNG_BASE64}`;
export const DEMO_LAUNCH_COVER_DATA_URL = `data:image/png;base64,${DEMO_LAUNCH_COVER_PNG_BASE64}`;

export const DEMO_MEDIA_FILES: Record<string, string> = {
  "/demo/media/poster-draft-ref.png": DEMO_REF_POSTER_DATA_URL,
  "/demo/media/launch-cover-v1010.png": DEMO_LAUNCH_COVER_DATA_URL,
};

export const DEMO_BRAND_SPEC_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 400" width="720" height="400">
  <rect x="0" y="0" width="720" height="400" rx="12" fill="#14161b"/>
  <rect x="24" y="24" width="672" height="352" rx="8" fill="#1c1f26" stroke="#343b48" stroke-width="1"/>
  <line x1="24" y1="96" x2="696" y2="96" stroke="#2a303c" stroke-width="1"/>
  <line x1="420" y1="96" x2="420" y2="376" stroke="#2a303c" stroke-width="1"/>
  <rect x="44" y="44" width="132" height="28" rx="6" fill="#eaa842"/>
  <text x="110" y="62" text-anchor="middle" fill="#14161b" font-family="system-ui, sans-serif" font-size="13" font-weight="700">16:9 版式安全区</text>
  <text x="200" y="63" fill="#b8c1d1" font-family="system-ui, sans-serif" font-size="14" font-weight="600">Hermes 中文社区版 · 发版海报视觉规范</text>
  <text x="48" y="136" fill="#f4f6fa" font-family="system-ui, sans-serif" font-size="24" font-weight="700">主标题区（对比度 14.2:1）</text>
  <text x="48" y="168" fill="#9ba6b8" font-family="system-ui, sans-serif" font-size="14">字号 28–36px · 最多 2 行 · 左侧留白 24px</text>
  <rect x="48" y="196" width="336" height="68" rx="8" fill="#232833" stroke="#3b4456" stroke-width="1"/>
  <text x="64" y="224" fill="#d8dee9" font-family="system-ui, sans-serif" font-size="13" font-weight="600">核心卖点标签（最多 3 枚）</text>
  <rect x="64" y="236" width="84" height="20" rx="4" fill="#2ec4a2"/>
  <text x="106" y="250" text-anchor="middle" fill="#101816" font-family="system-ui, sans-serif" font-size="11" font-weight="600">离线演示沙箱</text>
  <rect x="160" y="236" width="84" height="20" rx="4" fill="#3a4559"/>
  <text x="202" y="250" text-anchor="middle" fill="#e5e9f0" font-family="system-ui, sans-serif" font-size="11">周报与文案</text>
  <rect x="256" y="236" width="84" height="20" rx="4" fill="#3a4559"/>
  <text x="298" y="250" text-anchor="middle" fill="#e5e9f0" font-family="system-ui, sans-serif" font-size="11">读图与配图</text>
  <rect x="48" y="288" width="160" height="40" rx="6" fill="#2ec4a2"/>
  <text x="128" y="313" text-anchor="middle" fill="#0f1715" font-family="system-ui, sans-serif" font-size="13" font-weight="700">CTA 行动按钮区</text>
  <rect x="448" y="124" width="220" height="156" rx="8" fill="#232833" stroke="#455064" stroke-width="1"/>
  <rect x="448" y="124" width="220" height="24" rx="8" fill="#2d3444"/>
  <circle cx="466" cy="136" r="4" fill="#ee6c60"/>
  <circle cx="480" cy="136" r="4" fill="#eaa842"/>
  <circle cx="494" cy="136" r="4" fill="#2ec4a2"/>
  <text x="558" y="198" text-anchor="middle" fill="#f4f6fa" font-family="system-ui, sans-serif" font-size="14" font-weight="600">右侧桌面端截屏视口</text>
  <text x="558" y="222" text-anchor="middle" fill="#9ba6b8" font-family="system-ui, sans-serif" font-size="12">黄金比例 38% · 与文字区保持 24px 间距</text>
  <rect x="448" y="300" width="220" height="52" rx="6" fill="#181b22" stroke="#343b48" stroke-width="1"/>
  <text x="464" y="324" fill="#d8dee9" font-family="system-ui, sans-serif" font-size="12" font-weight="600">二维码 / 下载引导安全区</text>
  <text x="464" y="342" fill="#8893a6" font-family="system-ui, sans-serif" font-size="11">四周安全留白 ≥ 16px，避免紧贴边缘</text>
</svg>`;

export const DEMO_WORKSPACE_FILES: Record<string, string> = {
  "web/src/lib/session-export.ts": `export interface ExportMarkdownOptions {
  title: string;
  sessionId: string;
  includeToolSummary: boolean;
  redactLocalPaths: boolean;
  messages: Array<{ role: string; text: string; tools?: string[] }>;
}

const LOCAL_PATH_PATTERN = /(?:\\/Users\\/|\\/home\\/|[A-Za-z]:\\\\)[^\\s"'\\)]+/g;

export function sanitizeExportText(text: string, redactLocalPaths: boolean): string {
  if (!redactLocalPaths) return text;
  return text.replace(LOCAL_PATH_PATTERN, "<local-path>");
}

export function formatSessionMarkdown(options: ExportMarkdownOptions): string {
  const lines: string[] = [
    "---",
    \`title: \${options.title}\`,
    \`session_id: \${options.sessionId}\`,
    \`redacted_paths: \${options.redactLocalPaths}\`,
    "---",
    "",
    \`# \${options.title}\`,
    "",
  ];

  for (const msg of options.messages) {
    const roleLabel = msg.role === "user" ? "用户" : "Hermes";
    lines.push(\`## \${roleLabel}\`, "");
    lines.push(sanitizeExportText(msg.text, options.redactLocalPaths), "");
    if (options.includeToolSummary && msg.tools?.length) {
      lines.push(\`> 调用工具：\${msg.tools.join("、")}\`, "");
    }
  }
  return lines.join("\\n");
}
`,
  "web/src/components/chat/export-shortcut.ts": `import { registerGlobalShortcut } from "@/lib/shortcut-registry";

export interface ExportShortcutOptions {
  onTrigger: () => void;
  disabled?: () => boolean;
}

/** Register Mod+Shift+E to open the Markdown conversation export dialog. */
export function registerConversationExportShortcut(options: ExportShortcutOptions): () => void {
  return registerGlobalShortcut({
    id: "chat.export-markdown",
    priority: 40,
    handler(event) {
      if (options.disabled?.()) return false;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || !event.shiftKey || event.altKey) return false;
      if (event.key.toLowerCase() !== "e") return false;
      event.preventDefault();
      options.onTrigger();
      return true;
    },
  });
}
`,
  "web/src/lib/session-export.test.ts": `import { describe, expect, it } from "vitest";
import { formatSessionMarkdown, sanitizeExportText } from "./session-export";

describe("formatSessionMarkdown", () => {
  it("redacts local absolute paths when redactLocalPaths is enabled", () => {
    const out = sanitizeExportText("检查 /Users/alice/work/secret.env 完成", true);
    expect(out).toBe("检查 <local-path> 完成");
  });

  it("includes YAML frontmatter and optional tool summary lines", () => {
    const md = formatSessionMarkdown({
      title: "快捷键导出验证",
      sessionId: "demo-dev-feature",
      includeToolSummary: true,
      redactLocalPaths: true,
      messages: [
        { role: "user", text: "导出当前对话" },
        { role: "assistant", text: "已处理 /Users/alice/app.ts", tools: ["read_file", "patch"] },
      ],
    });
    expect(md).toContain("redacted_paths: true");
    expect(md).toContain("调用工具：read_file、patch");
    expect(md).not.toContain("/Users/alice");
  });
});
`,
  "README.md": `# Hermes Agent CN 桌面版（演示工作区）

这是演示模式内置的虚拟工作区，用于体验：
- 右侧预览栏「文件」标签页浏览与语法高亮
- 右侧预览栏「改动」标签页查看 Git Diff 与暂存状态
- 研发对话中的代码修改、测试验证与交互式 HTML 产物预览

所有读写均只在浏览器/应用内存中模拟，不会修改你本机硬盘上的任何文件。
`,
};

export const DEMO_GIT_REVIEW_FILES: ReviewFile[] = [
  {
    path: "web/src/lib/session-export.ts",
    added: 36,
    removed: 8,
    status: "M",
    staged: true,
  },
  {
    path: "web/src/components/chat/export-shortcut.ts",
    added: 22,
    removed: 0,
    status: "A",
    staged: false,
  },
  {
    path: "web/src/lib/session-export.test.ts",
    added: 24,
    removed: 0,
    status: "A",
    staged: false,
  },
];

export const DEMO_GIT_DIFFS: Record<string, string> = {
  "web/src/lib/session-export.ts": `diff --git a/web/src/lib/session-export.ts b/web/src/lib/session-export.ts
index 82c1f09..a91e4b2 100644
--- a/web/src/lib/session-export.ts
+++ b/web/src/lib/session-export.ts
@@ -1,12 +1,38 @@
 export interface ExportMarkdownOptions {
   title: string;
   sessionId: string;
+  includeToolSummary: boolean;
+  redactLocalPaths: boolean;
   messages: Array<{ role: string; text: string; tools?: string[] }>;
 }
${" "}
+const LOCAL_PATH_PATTERN = /(?:\\/Users\\/|\\/home\\/|[A-Za-z]:\\\\)[^\\s"'\\)]+/g;
+
+export function sanitizeExportText(text: string, redactLocalPaths: boolean): string {
+  if (!redactLocalPaths) return text;
+  return text.replace(LOCAL_PATH_PATTERN, "<local-path>");
+}
+
 export function formatSessionMarkdown(options: ExportMarkdownOptions): string {
-  const lines: string[] = [\`# \${options.title}\`, ""];
+  const lines: string[] = [
+    "---",
+    \`title: \${options.title}\`,
+    \`session_id: \${options.sessionId}\`,
+    \`redacted_paths: \${options.redactLocalPaths}\`,
+    "---",
+    "",
+    \`# \${options.title}\`,
+    "",
+  ];
   for (const msg of options.messages) {
     const roleLabel = msg.role === "user" ? "用户" : "Hermes";
     lines.push(\`## \${roleLabel}\`, "");
-    lines.push(msg.text, "");
+    lines.push(sanitizeExportText(msg.text, options.redactLocalPaths), "");
+    if (options.includeToolSummary && msg.tools?.length) {
+      lines.push(\`> 调用工具：\${msg.tools.join("、")}\`, "");
+    }
   }
   return lines.join("\\n");
 }`,
  "web/src/components/chat/export-shortcut.ts": `diff --git a/web/src/components/chat/export-shortcut.ts b/web/src/components/chat/export-shortcut.ts
new file mode 100644
index 0000000..4482ac1
--- /dev/null
+++ b/web/src/components/chat/export-shortcut.ts
@@ -0,0 +1,22 @@
+import { registerGlobalShortcut } from "@/lib/shortcut-registry";
+
+export interface ExportShortcutOptions {
+  onTrigger: () => void;
+  disabled?: () => boolean;
+}
+
+export function registerConversationExportShortcut(options: ExportShortcutOptions): () => void {
+  return registerGlobalShortcut({
+    id: "chat.export-markdown",
+    priority: 40,
+    handler(event) {
+      if (options.disabled?.()) return false;
+      const mod = event.metaKey || event.ctrlKey;
+      if (!mod || !event.shiftKey || event.altKey) return false;
+      if (event.key.toLowerCase() !== "e") return false;
+      event.preventDefault();
+      options.onTrigger();
+      return true;
+    },
+  });
+}`,
  "web/src/lib/session-export.test.ts": `diff --git a/web/src/lib/session-export.test.ts b/web/src/lib/session-export.test.ts
new file mode 100644
index 0000000..91bc74a
--- /dev/null
+++ b/web/src/lib/session-export.test.ts
@@ -0,0 +1,24 @@
+import { describe, expect, it } from "vitest";
+import { formatSessionMarkdown, sanitizeExportText } from "./session-export";
+
+describe("formatSessionMarkdown", () => {
+  it("redacts local absolute paths when redactLocalPaths is enabled", () => {
+    const out = sanitizeExportText("检查 /Users/alice/work/secret.env 完成", true);
+    expect(out).toBe("检查 <local-path> 完成");
+  });
+});`,
};
