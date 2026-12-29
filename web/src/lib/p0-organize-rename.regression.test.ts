// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { scopedSessionKey } from "./session-key";
import {
  __resetSessionProfilesForTests,
  noteListedSessions,
  rememberSessionProfile,
} from "./session-profile";
import { invalidateAttachedSessions, rememberSessionMapping } from "./session-map";
import { __resetUiStoreForTests } from "./ui-store";
import {
  readSessionTitleOverrides,
  rememberSessionTitleOverride,
} from "./session-ui-state";
import { requestSessionOrganizePlan } from "./session-organize";
import { renameSession } from "./session-rename";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
}));
vi.mock("./transport", () => transport);

function makeSession(
  id: string,
  profile: string,
  title: string,
  overrides: Partial<SessionSummary> = {},
): SessionSummary {
  return {
    id,
    profile,
    title,
    source: "web",
    model: "claude-opus-4-6",
    started_at: 100,
    ended_at: null,
    last_active: 200,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
    ...overrides,
  };
}

describe("P0-1 & P0-2 regressions: single-bucket organize owner and cross-profile rename isolation", () => {
  afterEach(() => {
    vi.clearAllMocks();
    invalidateAttachedSessions();
    __resetSessionProfilesForTests();
    __resetUiStoreForTests();
  });

  it("P0-1: single-bucket organize for non-active sibling sends the bucket owner profile, never active input.profile", async () => {
    transport.fetchJSON.mockResolvedValue({
      new_folders: [],
      moves: [{ session_id: "only", folder_id: "fld_alpha" }],
      model: "alpha-model",
    });

    const alphaOnly = makeSession("only", "alpha", "alpha-only", {
      preview: "alpha-context",
      cwd: "/alpha",
    });

    const plan = await requestSessionOrganizePlan({
      folders: [
        {
          id: "fld_alpha",
          name: "Alpha 分类",
          icon: "folder",
          color: "blue",
          defaultCwd: "/alpha",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      sessions: [alphaOnly],
      ownerOf: (sess) => sess.profile ?? "default",
      profile: "default",
    });

    expect(transport.fetchJSON).toHaveBeenCalledTimes(1);
    const [, init] = transport.fetchJSON.mock.calls[0] as [string, { body?: string }];
    const sentBody = JSON.parse(init?.body ?? "{}") as { profile?: string; sessions?: Array<{ id: string }> };
    expect(sentBody.profile).toBe("alpha");
    expect(sentBody.sessions?.map((s) => s.id)).toEqual(["only"]);
    expect(plan.moves[0]?.profile).toBe("alpha");
    expect(plan.moves[0]?.sessionKey).toBe(scopedSessionKey({ id: "only", profile: "alpha" }));
  });

  it("P0-2: cross-profile rename forwards explicit owner on first and retry calls and isolates local title overrides by composite key", async () => {
    // Both default/dup and alpha/dup listed while default is active
    noteListedSessions("default", ["dup"]);
    noteListedSessions("alpha", ["dup"]);
    rememberSessionMapping("gw-default", "dup", "default");
    rememberSessionProfile("gw-default", "default");

    const setSessionTitle = vi
      .fn()
      .mockRejectedValueOnce(new Error("Session not found"))
      .mockResolvedValueOnce("alpha-only");
    const resumeSession = vi.fn().mockResolvedValue("gw-alpha");

    await renameSession("dup", "alpha-only", { setSessionTitle, resumeSession }, "alpha");

    expect(setSessionTitle).toHaveBeenNthCalledWith(1, "dup", "alpha-only", "alpha");
    expect(resumeSession).toHaveBeenCalledWith("dup", "alpha");
    expect(setSessionTitle).toHaveBeenNthCalledWith(2, "gw-alpha", "alpha-only", "alpha");

    const overrides = readSessionTitleOverrides();
    expect(overrides["dup"]).toBeUndefined();
    expect(overrides[scopedSessionKey({ id: "dup", profile: "alpha" })]).toBe("alpha-only");

    // Verify dynamic import of resolveSessionTitleOverride isolates default/dup vs alpha/dup
    const uiState = (await import("./session-ui-state")) as Record<string, unknown>;
    expect(typeof uiState.resolveSessionTitleOverride).toBe("function");
    const resolve = uiState.resolveSessionTitleOverride as (
      map: Record<string, string>,
      id: string,
      profile?: string | null,
    ) => string | undefined;
    expect(resolve(overrides, "dup", "alpha")).toBe("alpha-only");
    expect(resolve(overrides, "dup", "default")).toBeUndefined();

    // Writing a separate override for default/dup must never affect alpha/dup
    (rememberSessionTitleOverride as (id: string, title: string, profile?: string | null) => void)(
      "dup",
      "default-title",
      "default",
    );
    const updated = readSessionTitleOverrides();
    expect(resolve(updated, "dup", "default")).toBe("default-title");
    expect(resolve(updated, "dup", "alpha")).toBe("alpha-only");
  });
});
