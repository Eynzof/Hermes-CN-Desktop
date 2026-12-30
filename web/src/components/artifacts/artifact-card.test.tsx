// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetSessionProfilesForTests,
  rememberSessionProfile,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetPreviewRailAutoOpenStateForTests,
  artifactAutoOpenPreferenceAtom,
  markSessionRailManuallyDismissed,
} from "@/stores/preview-rail";
import {
  classifyArtifactFence,
  splitMarkdownWithArtifacts,
} from "./artifact-detection";
import {
  ArtifactCard,
  ArtifactChatContext,
  resetArtifactCardPersistenceCacheForTests,
} from "./artifact-card";
import { MarkdownText } from "@/components/chat/markdown-renderer";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    postJSON: vi.fn(),
  };
});

import { postJSON } from "@/lib/transport";

afterEach(() => {
  cleanup();
  resetArtifactCardPersistenceCacheForTests();
  __resetPreviewRailAutoOpenStateForTests();
  getDefaultStore().set(activeProfileAtom, "default");
  __resetSessionProfilesForTests();
  vi.clearAllMocks();
});

describe("ArtifactCard detection thresholds", () => {
  it("detects full HTML document >= 160 chars and rejects shorter HTML", () => {
    const shortHtml = "<!DOCTYPE html><html><body>hi</body></html>";
    expect(classifyArtifactFence("html", shortHtml)).toBeNull();

    const fullHtml = `<!DOCTYPE html><html><head><title>销售大盘</title></head><body><h1>销售大盘</h1><p>${"x".repeat(120)}</p></body></html>`;
    const detected = classifyArtifactFence("html", fullHtml);
    expect(detected?.kind).toBe("page");
    expect(detected?.title).toBe("销售大盘");
    expect(detected?.entryFile).toBe("index.html");
  });

  it("detects HTML fragment only when >= 1200 chars", () => {
    const smallFragment = `<div class="card">${"a".repeat(400)}</div>`;
    expect(classifyArtifactFence("html", smallFragment)).toBeNull();

    const largeFragment = `<div class="card">${"a".repeat(1220)}</div>`;
    expect(classifyArtifactFence("html", largeFragment)?.kind).toBe("page");
  });

  it("detects SVG >= 1200 chars containing <svg and rejects smaller or non-svg xml", () => {
    const smallSvg = `<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>`;
    expect(classifyArtifactFence("svg", smallSvg)).toBeNull();

    const nonSvgXml = `<root>${"a".repeat(1400)}</root>`;
    expect(classifyArtifactFence("xml", nonSvgXml)).toBeNull();

    const largeSvg = `<svg xmlns="http://www.w3.org/2000/svg"><title>拓扑图</title><path d="${"M0 0 ".repeat(300)}"/></svg>`;
    const detected = classifyArtifactFence("svg", largeSvg);
    expect(detected?.kind).toBe("svg");
    expect(detected?.title).toBe("拓扑图");
  });

  it("detects slides fence or markdown fence with <!-- aspect:", () => {
    const slidesFence = "# 封面\n\n---\n\n## 内容页";
    expect(classifyArtifactFence("slides", slidesFence)?.kind).toBe("slides");

    const mdWithAspect = "<!-- aspect: 4:3 -->\n# 汇报\n\n---\n\n## 总结";
    expect(classifyArtifactFence("markdown", mdWithAspect)?.kind).toBe("slides");

    const ordinaryMd = "# 普通文档\n\n这里只有普通 Markdown 内容。";
    expect(classifyArtifactFence("markdown", ordinaryMd)).toBeNull();
  });

  it("detects long code >= 48 lines or >= 3000 chars and excludes mermaid/diff/log/txt", () => {
    const lines47 = Array.from({ length: 47 }, (_, i) => `const x${i} = ${i};`).join("\n");
    expect(classifyArtifactFence("ts", lines47)).toBeNull();

    const lines48 = Array.from({ length: 48 }, (_, i) => `const x${i} = ${i};`).join("\n");
    expect(classifyArtifactFence("ts", lines48)?.kind).toBe("code");

    const chars3000 = `const payload = "${"a".repeat(3005)}";`;
    expect(classifyArtifactFence("ts", chars3000)?.kind).toBe("code");

    for (const excluded of ["mermaid", "diff", "log", "txt"]) {
      expect(classifyArtifactFence(excluded, lines48)).toBeNull();
      expect(classifyArtifactFence(excluded, chars3000)).toBeNull();
    }
  });

  it("returns a single markdown segment when no block meets artifact thresholds", () => {
    const plain = "Hello\n\n```ts\nconst a = 1;\n```\n\nWorld";
    const segments = splitMarkdownWithArtifacts(plain, false);
    expect(segments).toEqual([{ type: "markdown", text: plain }]);
  });
});

describe("ArtifactCard no-hijack and idempotent auto-persistence", () => {
  const sampleHtml = `<!DOCTYPE html><html><head><title>可视化报表</title></head><body><main>${"data ".repeat(50)}</main></body></html>`;
  const detected = classifyArtifactFence("html", sampleHtml)!;
  const block = { ...detected, rawFence: `\`\`\`html\n${sampleHtml}\n\`\`\`` };

  it("auto-opens once on live completion for renderable page, never hijacks during streaming or after manual session collapse", async () => {
    const openArtifact = vi.fn();
    vi.mocked(postJSON).mockResolvedValue({
      slug: "auto-abc123def456",
      title: "可视化报表",
      kind: "page",
      source: "auto",
      icon: null,
      summary: null,
      project: null,
      session_id: "sess-1",
      session_title: "测试会话",
      profile: "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: sampleHtml.length,
      file_count: 1,
      created_at: "2026-12-26T10:00:00Z",
      updated_at: "2026-12-26T10:00:00Z",
      versions: [],
      current_files: [],
    });

    const { rerender } = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-1", sessionTitle: "测试会话", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: true }} streaming />
      </ArtifactChatContext.Provider>,
    );

    // During streaming: no hijack, no premature persistence POST.
    expect(openArtifact).not.toHaveBeenCalled();
    expect(postJSON).not.toHaveBeenCalled();

    // After streaming finishes: persists once AND auto-opens once (default preference ON).
    rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-1", sessionTitle: "测试会话", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
      </ArtifactChatContext.Provider>,
    );

    await waitFor(() => {
      expect(postJSON).toHaveBeenCalledTimes(1);
    });
    expect(postJSON).toHaveBeenCalledWith(
      "/api/artifacts",
      expect.objectContaining({
        kind: "page",
        source: "auto",
        session_id: "sess-1",
        content_hash: block.contentHash,
      }),
      expect.anything(),
    );
    expect(openArtifact).toHaveBeenCalledTimes(1);

    // Explicit user click opens PreviewRail with the persisted slug.
    fireEvent.click(screen.getByRole("button", { name: /打开产物预览：可视化报表/ }));
    expect(openArtifact).toHaveBeenCalledTimes(2);
    expect(openArtifact).toHaveBeenLastCalledWith(
      expect.objectContaining({
        slug: "auto-abc123def456",
        view: "preview",
      }),
    );
  });

  it("never auto-opens after user manually collapses the right rail in this session or turns off the preference", async () => {
    const openArtifact = vi.fn();
    vi.mocked(postJSON).mockResolvedValue({
      slug: "auto-suppressed",
      title: "可视化报表",
      kind: "page",
      source: "auto",
      icon: null,
      summary: null,
      project: null,
      session_id: "sess-dismissed",
      session_title: "手动收起会话",
      profile: "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: sampleHtml.length,
      file_count: 1,
      created_at: "2026-12-26T10:00:00Z",
      updated_at: "2026-12-26T10:00:00Z",
      versions: [],
      current_files: [],
    });

    // User manually collapsed the rail during this session -> must NOT steal focus!
    markSessionRailManuallyDismissed("sess-dismissed");
    const first = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-dismissed", sessionTitle: "手动收起会话", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: true }} streaming />
      </ArtifactChatContext.Provider>,
    );
    first.rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-dismissed", sessionTitle: "手动收起会话", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
      </ArtifactChatContext.Provider>,
    );
    await waitFor(() => expect(postJSON).toHaveBeenCalledTimes(1));
    expect(openArtifact).not.toHaveBeenCalled();
    first.unmount();

    // Turning off the persistent preference also suppresses auto-open in a fresh session
    getDefaultStore().set(artifactAutoOpenPreferenceAtom, false);
    const second = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-pref-off", sessionTitle: "关闭自动展开", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: true }} streaming />
      </ArtifactChatContext.Provider>,
    );
    second.rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-pref-off", sessionTitle: "关闭自动展开", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
      </ArtifactChatContext.Provider>,
    );
    await waitFor(() => expect(postJSON).toHaveBeenCalledTimes(2));
    expect(openArtifact).not.toHaveBeenCalled();
    second.unmount();
  });

  it("persists and deduplicates cross-profile session artifacts under the session owner profile", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");
    rememberSessionProfile("sess-work-only", "work");

    const openArtifact = vi.fn();
    vi.mocked(postJSON).mockImplementation(async (path: string) => ({
      slug: path.includes("profile=work") ? "work-slug" : "default-slug",
      title: "可视化报表",
      kind: "page",
      source: "auto",
      icon: null,
      summary: null,
      project: null,
      session_id: "sess-work-only",
      session_title: "工作会话",
      profile: path.includes("profile=work") ? "work" : "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: sampleHtml.length,
      file_count: 1,
      created_at: "2026-12-28T10:00:00Z",
      updated_at: "2026-12-28T10:00:00Z",
      versions: [],
      current_files: [],
    }));

    const { rerender } = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-work-only", sessionTitle: "工作会话", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
      </ArtifactChatContext.Provider>,
    );

    await waitFor(() => {
      expect(postJSON).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(postJSON).mock.calls[0]?.[0]).toBe("/api/artifacts?profile=work");
    expect(vi.mocked(postJSON).mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        session_id: "sess-work-only",
        profile: "work",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /打开产物预览：可视化报表/ }));
    expect(openArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "work-slug",
        profile: "work",
        inlineDraft: expect.objectContaining({ profile: "work" }),
      }),
    );

    // Same sessionId + contentHash under a different explicit owner profile must NOT collide in dedup cache.
    rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-work-only", sessionTitle: "默认会话", profile: "default", openArtifact }}
      >
        <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
      </ArtifactChatContext.Provider>,
    );

    await waitFor(() => {
      expect(postJSON).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(postJSON).mock.calls[1]?.[0]).toBe("/api/artifacts?profile=default");
  });

  it("defers auto-POST during cached/shared session switch until router aligns, never posting to work when switching to default/B", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "default");
    // Session B exists in BOTH default and work caches, with "work" most recently used!
    rememberSessionProfile("sess-shared-b", "default");
    rememberSessionProfile("sess-shared-b", "work");

    const openArtifact = vi.fn();
    vi.mocked(postJSON).mockResolvedValue({
      slug: "default-cached-slug",
      title: "可视化报表",
      kind: "page",
      source: "auto",
      icon: null,
      summary: null,
      project: null,
      session_id: "sess-shared-b",
      session_title: "默认共享会话 B",
      profile: "default",
      entry_file: "index.html",
      file_path: null,
      url: null,
      language: null,
      current_version: 1,
      version_count: 1,
      size_bytes: sampleHtml.length,
      file_count: 1,
      created_at: "2026-12-28T10:00:00Z",
      updated_at: "2026-12-28T10:00:00Z",
      versions: [],
      current_files: [],
    });

    function RouteHarness({ sessionId }: { sessionId: string }) {
      const navigate = useNavigate();
      return (
        <>
          <button
            type="button"
            data-testid="align-route-default-b"
            onClick={() => navigate("/tasks/sess-shared-b?profile=default")}
          >
            align
          </button>
          <ArtifactChatContext.Provider
            value={{ sessionId, sessionTitle: "默认共享会话 B", openArtifact }}
          >
            <ArtifactCard artifact={{ ...block, incomplete: false }} streaming={false} />
          </ArtifactChatContext.Provider>
        </>
      );
    }

    // URL still points to /tasks/sess-a?profile=work while component renders shared session B.
    render(
      <MemoryRouter initialEntries={["/tasks/sess-a?profile=work"]}>
        <RouteHarness sessionId="sess-shared-b" />
      </MemoryRouter>,
    );

    await new Promise((r) => window.setTimeout(r, 25));
    // Must NOT prematurely POST into "work" (even though sessionProfileOf("sess-shared-b") === "work")!
    expect(postJSON).not.toHaveBeenCalled();

    // Once router commits /tasks/sess-shared-b?profile=default, auto-POST runs ONLY against "default".
    fireEvent.click(screen.getByTestId("align-route-default-b"));
    await waitFor(() => {
      expect(postJSON).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(postJSON).mock.calls[0]?.[0]).toBe("/api/artifacts?profile=default");
    expect(vi.mocked(postJSON).mock.calls.some((call) => String(call[0]).includes("profile=work"))).toBe(false);
  });

  it("P1-3: auto-opens <600-char TSX/HTML and end-of-stream closed fences via MarkdownText, never on cold history load", async () => {
    const shortTsx = [
      'import React, { useState } from "react";',
      "export default function CounterCard() {",
      "  const [n, setN] = useState(0);",
      "  return <button onClick={() => setN(n + 1)}>点击 {n}</button>;",
      "}",
    ].join("\n");
    const shortHtml = `<!DOCTYPE html><html><head><title>短页</title></head><body><h1>实时生成短页</h1><p>${"内容".repeat(50)}</p></body></html>`;
    expect(shortTsx.length).toBeLessThan(600);
    expect(shortHtml.length).toBeLessThan(600);

    vi.mocked(postJSON).mockResolvedValue({
      slug: "auto-live-stream",
      title: "CounterCard · TSX",
      kind: "page",
      source: "auto",
      icon: null,
      summary: null,
      project: null,
      session_id: "sess-stream-short",
      session_title: "短产物测试",
      profile: "default",
      entry_file: "component.tsx",
      file_path: null,
      url: null,
      language: "tsx",
      current_version: 1,
      version_count: 1,
      size_bytes: shortTsx.length,
      file_count: 1,
      created_at: "2026-12-30T10:00:00Z",
      updated_at: "2026-12-30T10:00:00Z",
      versions: [],
      current_files: [],
    });

    // 1. Live stream of <600-char TSX (suppressed while streaming, closes at end of stream)
    const openTsx = vi.fn();
    const unclosedTsxMd = `正在生成组件：\n\n\`\`\`tsx\n${shortTsx}`;
    const closedTsxMd = `正在生成组件：\n\n\`\`\`tsx\n${shortTsx}\n\`\`\``;
    const view1 = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-stream-short", sessionTitle: "短产物测试", openArtifact: openTsx }}
      >
        <MarkdownText text={unclosedTsxMd} streaming />
      </ArtifactChatContext.Provider>,
    );
    expect(openTsx).not.toHaveBeenCalled();

    // Stream finishes with closing fence in the same final update -> MUST auto-open once!
    view1.rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-stream-short", sessionTitle: "短产物测试", openArtifact: openTsx }}
      >
        <MarkdownText text={closedTsxMd} streaming={false} />
      </ArtifactChatContext.Provider>,
    );
    await waitFor(() => {
      expect(openTsx).toHaveBeenCalledTimes(1);
    });
    expect(openTsx).toHaveBeenCalledWith(
      expect.objectContaining({
        inlineDraft: expect.objectContaining({ language: "tsx", entryFile: "component.tsx" }),
      }),
    );
    view1.unmount();

    // 2. Live stream of <600-char HTML doc (deferred during streaming, auto-opens on completion)
    const openHtml = vi.fn();
    const closedHtmlMd = `完成页面：\n\n\`\`\`html\n${shortHtml}\n\`\`\``;
    const view2 = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-stream-html", sessionTitle: "短 HTML", openArtifact: openHtml }}
      >
        <MarkdownText text={closedHtmlMd} streaming />
      </ArtifactChatContext.Provider>,
    );
    expect(openHtml).not.toHaveBeenCalled();

    view2.rerender(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-stream-html", sessionTitle: "短 HTML", openArtifact: openHtml }}
      >
        <MarkdownText text={closedHtmlMd} streaming={false} />
      </ArtifactChatContext.Provider>,
    );
    await waitFor(() => {
      expect(openHtml).toHaveBeenCalledTimes(1);
    });
    view2.unmount();

    // 3. Cold history load (streaming=false on mount) MUST NOT auto-open
    const openHistory = vi.fn();
    const view3 = render(
      <ArtifactChatContext.Provider
        value={{ sessionId: "sess-cold-history", sessionTitle: "历史记录", openArtifact: openHistory }}
      >
        <MarkdownText text={closedHtmlMd} streaming={false} />
      </ArtifactChatContext.Provider>,
    );
    await new Promise((r) => window.setTimeout(r, 25));
    expect(openHistory).not.toHaveBeenCalled();
    view3.unmount();
  });
});
