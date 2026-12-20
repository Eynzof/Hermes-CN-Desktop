// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blobIdOf } from "@/lib/bots/blob-avatars";
import { parseRoster, toAgents } from "@/lib/bots/roster";

const profiles = parseRoster({
  profiles: [
    { name: "writer", ui_meta: { "hermes-bots": { blob: "blob-12" } } },
    { name: "plain" },
  ],
});
vi.mock("@/hooks/use-agents", () => ({
  useAgents: () => ({ profiles, agents: toAgents(profiles) }),
  useAgentAvatar: () => ({ data: null }),
}));

import { ProfileAvatar } from "./profile-avatar";

afterEach(cleanup);

const blobOf = (container: HTMLElement) => container.querySelector("[data-blob]")?.getAttribute("data-blob");

describe("按档案名显示头像", () => {
  it("名册里有：智能体用它挑的团子，普通档案按档案名分", () => {
    expect(blobOf(render(<ProfileAvatar profile="writer" fallbackSeed="m-1" />).container)).toBe("blob-12");
    cleanup();
    expect(blobOf(render(<ProfileAvatar profile="plain" fallbackSeed="m-2" />).container)).toBe(blobIdOf("plain"));
  });

  it("名册里查不到（档案删了）才按 fallbackSeed 分", () => {
    expect(blobOf(render(<ProfileAvatar profile="gone" fallbackSeed="member-gone" />).container)).toBe(blobIdOf("member-gone"));
    cleanup();
    expect(blobOf(render(<ProfileAvatar profile="gone" />).container)).toBe(blobIdOf("gone"));
  });
});
