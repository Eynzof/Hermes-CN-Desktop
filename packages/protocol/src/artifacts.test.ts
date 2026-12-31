import { describe, expect, it } from "vitest";

import {
  ARTIFACT_DEFAULT_ENTRY_FILES,
  ARTIFACT_KINDS,
  ARTIFACT_SOURCES,
  ARTIFACT_WS_EVENT_TYPES,
  ArtifactContentResponse,
  ArtifactDetail,
  ArtifactFileEntry,
  ArtifactKind,
  ArtifactListResponse,
  ArtifactSandboxInfo,
  ArtifactSource,
  ArtifactSummary,
  ArtifactVersionConflictError,
  ArtifactVersionSummary,
  ArtifactWsEvent,
  CreateArtifactRequest,
  EditArtifactRequest,
  ReindexArtifactsResponse,
  UpdateArtifactMetaRequest,
  buildArtifactSandboxUrl,
  isArtifactKind,
  isArtifactSource,
  isArtifactWsEvent,
  isSafeArtifactRelativePath,
  isSafeArtifactSlug,
  parseArtifactContentResponse,
  parseArtifactDetail,
  parseArtifactListResponse,
  parseArtifactSandboxInfo,
  parseArtifactSummary,
  parseArtifactWsEvent,
} from "./index";

const SAMPLE_SUMMARY = {
  slug: "ab12cd34ef56",
  title: "Q4 Revenue Dashboard",
  kind: "page" as const,
  source: "published" as const,
  icon: "chart",
  summary: "Interactive Q4 revenue breakdown by region.",
  project: "finance",
  session_id: "sess-123",
  session_title: "Analyze Q4 numbers",
  profile: "default",
  entry_file: "index.html",
  file_path: null,
  url: null,
  language: null,
  current_version: 2,
  version_count: 2,
  size_bytes: 4096,
  file_count: 2,
  created_at: "2026-12-26T10:00:00Z",
  updated_at: "2026-12-26T12:00:00Z",
};

const SAMPLE_VERSION = {
  version: 2,
  label: "Add dark mode support",
  entry_file: "index.html",
  file_count: 2,
  size_bytes: 4096,
  sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  created_at: "2026-12-26T12:00:00Z",
};

const SAMPLE_FILE = {
  path: "assets/data.json",
  mime_type: "application/json",
  size_bytes: 512,
  sha256: "a".repeat(64),
};

describe("Artifact protocol enums & guards", () => {
  it("matches all frozen ArtifactKind and ArtifactSource values", () => {
    expect(ARTIFACT_KINDS).toEqual([
      "page",
      "markdown",
      "slides",
      "files",
      "svg",
      "code",
      "image",
      "pdf",
      "link",
    ]);
    expect(ARTIFACT_SOURCES).toEqual(["published", "auto"]);
    expect(ARTIFACT_DEFAULT_ENTRY_FILES.page).toBe("index.html");
    expect(ARTIFACT_DEFAULT_ENTRY_FILES.slides).toBe("slides.md");

    for (const kind of ARTIFACT_KINDS) {
      expect(ArtifactKind.parse(kind)).toBe(kind);
      expect(isArtifactKind(kind)).toBe(true);
    }
    expect(isArtifactKind("video")).toBe(false);
    expect(isArtifactKind(null)).toBe(false);

    for (const source of ARTIFACT_SOURCES) {
      expect(ArtifactSource.parse(source)).toBe(source);
      expect(isArtifactSource(source)).toBe(true);
    }
    expect(isArtifactSource("manual")).toBe(false);
  });

  it("validates safe slugs and relative POSIX paths", () => {
    expect(isSafeArtifactSlug("ab12cd34ef56")).toBe(true);
    expect(isSafeArtifactSlug("auto-0123456789ab")).toBe(true);
    expect(isSafeArtifactSlug("report_v1.2")).toBe(true);
    expect(isSafeArtifactSlug("")).toBe(false);
    expect(isSafeArtifactSlug("..")).toBe(false);
    expect(isSafeArtifactSlug("a..b")).toBe(false);
    expect(isSafeArtifactSlug("a/b")).toBe(false);
    expect(isSafeArtifactSlug("a\\b")).toBe(false);

    expect(isSafeArtifactRelativePath("index.html")).toBe(true);
    expect(isSafeArtifactRelativePath("assets/charts/revenue.json")).toBe(true);
    expect(isSafeArtifactRelativePath("中文/报告 v1.pdf")).toBe(true);
    expect(isSafeArtifactRelativePath("")).toBe(false);
    expect(isSafeArtifactRelativePath("/etc/passwd")).toBe(false);
    expect(isSafeArtifactRelativePath("assets/")).toBe(false);
    expect(isSafeArtifactRelativePath("assets//a.js")).toBe(false);
    expect(isSafeArtifactRelativePath("../secret.txt")).toBe(false);
    expect(isSafeArtifactRelativePath("a/../b.txt")).toBe(false);
    expect(isSafeArtifactRelativePath("./index.html")).toBe(false);
    expect(isSafeArtifactRelativePath("a\\b.txt")).toBe(false);
    expect(isSafeArtifactRelativePath("a\0b.txt")).toBe(false);
  });
});

describe("Artifact entity & REST schemas", () => {
  it("parses ArtifactSummary, ArtifactVersionSummary, ArtifactFileEntry, and ArtifactDetail", () => {
    expect(parseArtifactSummary(SAMPLE_SUMMARY)).toEqual(SAMPLE_SUMMARY);
    expect(ArtifactVersionSummary.parse(SAMPLE_VERSION)).toEqual(SAMPLE_VERSION);
    expect(ArtifactFileEntry.parse(SAMPLE_FILE)).toEqual(SAMPLE_FILE);

    const detail = parseArtifactDetail({
      ...SAMPLE_SUMMARY,
      versions: [SAMPLE_VERSION],
      current_files: [
        { path: "index.html", mime_type: "text/html", size_bytes: 3584, sha256: "b".repeat(64) },
        SAMPLE_FILE,
      ],
      extra_future_field: true,
    });
    expect(detail.versions).toHaveLength(1);
    expect(detail.current_files).toHaveLength(2);
    expect((detail as Record<string, unknown>).extra_future_field).toBe(true);
  });

  it("rejects path traversal in ArtifactFileEntry and invalid version numbers", () => {
    expect(
      ArtifactFileEntry.safeParse({ ...SAMPLE_FILE, path: "../escape.txt" }).success,
    ).toBe(false);
    expect(
      ArtifactSummary.safeParse({ ...SAMPLE_SUMMARY, current_version: 0 }).success,
    ).toBe(false);
    expect(
      ArtifactDetail.safeParse({ ...SAMPLE_SUMMARY, versions: [], current_files: [] }).success,
    ).toBe(true);
  });

  it("parses ArtifactListResponse, ArtifactContentResponse, and ReindexArtifactsResponse", () => {
    const list = parseArtifactListResponse({
      items: [SAMPLE_SUMMARY],
      total: 1,
      projects: ["finance"],
      counts_by_kind: { page: 1 },
      indexed_at: "2026-12-26T12:00:00Z",
    });
    expect(list.total).toBe(1);
    expect(list.projects).toEqual(["finance"]);
    expect(list.counts_by_kind.page).toBe(1);

    const content = parseArtifactContentResponse({
      slug: "ab12cd34ef56",
      version: 2,
      path: "index.html",
      mime_type: "text/html",
      size_bytes: 18,
      encoding: "utf-8",
      content: "<h1>Hello</h1>",
      sha256: "c".repeat(64),
    });
    expect(content.encoding).toBe("utf-8");

    expect(
      ArtifactContentResponse.safeParse({
        slug: "ab12cd34ef56",
        version: 1,
        path: "image.png",
        mime_type: "image/png",
        size_bytes: 4,
        encoding: "base64",
        content: "AAAA",
        sha256: "d".repeat(64),
      }).success,
    ).toBe(true);
    expect(
      ArtifactContentResponse.safeParse({
        slug: "ab12cd34ef56",
        version: 1,
        path: "a.bin",
        mime_type: "application/octet-stream",
        size_bytes: 4,
        encoding: "hex",
        content: "deadbeef",
        sha256: "d".repeat(64),
      }).success,
    ).toBe(false);

    const reindex = ReindexArtifactsResponse.parse({
      scanned_sessions: 42,
      indexed_artifacts: 17,
      duration_ms: 88.5,
    });
    expect(reindex.scanned_sessions).toBe(42);
    expect(reindex.indexed_artifacts).toBe(17);

    expect(
      ArtifactVersionConflictError.parse({ error: "version_conflict", current_version: 3 }),
    ).toEqual({ error: "version_conflict", current_version: 3 });

    expect(ArtifactListResponse.safeParse({ items: [], total: -1 }).success).toBe(false);
  });

  it("validates CreateArtifactRequest, EditArtifactRequest, and UpdateArtifactMetaRequest", () => {
    const createReq = CreateArtifactRequest.parse({
      slug: "deck-q4",
      base_version: 1,
      title: "Q4 Strategy Slides",
      kind: "slides",
      source: "published",
      icon: "slides",
      summary: "Board review slide deck",
      project: "exec",
      session_id: "sess-1",
      session_title: "Draft deck",
      label: "Initial draft",
      entry_file: "slides.md",
      files: [{ as: "slides.md", content: "# Slide 1\n---\n# Slide 2" }],
      mode: "patch",
      remove: ["old.css"],
      language: null,
      content_hash: "deadbeef",
    });
    expect(createReq.kind).toBe("slides");
    expect(createReq.mode).toBe("patch");

    expect(
      CreateArtifactRequest.safeParse({
        title: "Bad file path",
        kind: "page",
        files: [{ as: "../evil.html", content: "<script/>" }],
      }).success,
    ).toBe(false);

    const editReq = EditArtifactRequest.parse({
      base_version: 2,
      path: "index.html",
      edits: [{ old_text: "<h1>Old</h1>", new_text: "<h1>New</h1>" }],
      title: "Updated Title",
      label: "Fix heading",
      project: null,
    });
    expect(editReq.edits).toHaveLength(1);
    expect(
      EditArtifactRequest.safeParse({ base_version: 1, edits: [] }).success,
    ).toBe(false);

    const metaReq = UpdateArtifactMetaRequest.parse({
      title: "Renamed",
      project: "alpha",
      summary: null,
      icon: "doc",
    });
    expect(metaReq.title).toBe("Renamed");
  });
});

describe("ArtifactSandboxInfo, URL builder, and ArtifactWsEvent", () => {
  const sandboxInfo = {
    baseUrl: "http://127.0.0.1:54321",
    nonce: "0123456789abcdef0123456789abcdef",
    profile: "default", slug: "ab12cd34ef56", version: 3,
    pureOffline: false,
  };

  it("validates ArtifactSandboxInfo and rejects malformed nonces", () => {
    expect(parseArtifactSandboxInfo(sandboxInfo)).toEqual(sandboxInfo);
    expect(
      ArtifactSandboxInfo.safeParse({ ...sandboxInfo, nonce: "too-short" }).success,
    ).toBe(false);
    expect(
      ArtifactSandboxInfo.safeParse({ ...sandboxInfo, nonce: "g".repeat(32) }).success,
    ).toBe(false);
    expect(
      ArtifactSandboxInfo.safeParse({ ...sandboxInfo, baseUrl: "not-a-url" }).success,
    ).toBe(false);
  });

  it("builds safe loopback sandbox preview URLs with encoded paths and theme query", () => {
    const scope = { slug: "ab12cd34ef56", version: 3, path: "index.html" };
    for (const mismatch of [{ slug: "other" }, { version: 1 }, { profile: "other" }]) {
      expect(() => buildArtifactSandboxUrl(sandboxInfo, { ...scope, ...mismatch })).toThrow();
    }
    const url = buildArtifactSandboxUrl(sandboxInfo, {
      slug: "ab12cd34ef56",
      version: 3,
      path: "charts/月度 报告.html",
      mode: "dark",
      theme: "dark-modern",
    });
    expect(url).toBe(
      "http://127.0.0.1:54321/p/0123456789abcdef0123456789abcdef/charts/%E6%9C%88%E5%BA%A6%20%E6%8A%A5%E5%91%8A.html?mode=dark&theme=dark-modern",
    );

    expect(() =>
      buildArtifactSandboxUrl(sandboxInfo, {
        slug: "../bad",
        version: 1,
        path: "index.html",
      }),
    ).toThrow(/slug/i);
    expect(() =>
      buildArtifactSandboxUrl(sandboxInfo, {
        slug: "ok",
        version: 0,
        path: "index.html",
      }),
    ).toThrow(/version/i);
    expect(() =>
      buildArtifactSandboxUrl(sandboxInfo, {
        slug: "ok",
        version: 1,
        path: "../escape.html",
      }),
    ).toThrow(/path/i);
  });

  it("validates ArtifactWsEvent for created / updated / deleted", () => {
    for (const type of ARTIFACT_WS_EVENT_TYPES) {
      const event = {
        type,
        session_id: "sess-123",
        payload: {
          slug: "ab12cd34ef56",
          title: "Q4 Dashboard",
          kind: "page",
          source: "published",
          current_version: 2,
          session_id: "sess-123",
          updated_at: "2026-12-26T12:00:00Z",
        },
      };
      expect(isArtifactWsEvent(event)).toBe(true);
      expect(parseArtifactWsEvent(event).type).toBe(type);
    }

    expect(
      isArtifactWsEvent({
        type: "artifact.unknown",
        payload: {
          slug: "ab12cd34ef56",
          title: "x",
          kind: "page",
          source: "published",
          current_version: 1,
          session_id: null,
          updated_at: "2026-12-26T12:00:00Z",
        },
      }),
    ).toBe(false);
    expect(ArtifactWsEvent.safeParse({ type: "artifact.created", payload: {} }).success).toBe(
      false,
    );
  });
});
