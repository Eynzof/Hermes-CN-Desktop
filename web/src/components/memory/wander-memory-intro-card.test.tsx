// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));

import {
  WANDER_MEMORY_WEBSITE_URL,
  WanderMemoryIntroCard,
} from "./wander-memory-intro-card";

const INTRO_CARD_CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "wander-memory-intro-card.module.css",
);

describe("WanderMemoryIntroCard", () => {
  afterEach(() => {
    cleanup();
    mocks.openExternalUrl.mockClear();
  });

  it("renders plain Chinese description for 记忆星图（Wander Memory） and opens the official webpage", () => {
    render(<WanderMemoryIntroCard />);

    expect(screen.getByTestId("wander-memory-intro-card")).toBeTruthy();
    expect(screen.getByText("记忆星图（Wander Memory）")).toBeTruthy();
    expect(
      screen.getByText(/Hermes 中文社区自研的本地长期记忆引擎/),
    ).toBeTruthy();
    expect(screen.getByText(/原有内置记忆完整保留/)).toBeTruthy();

    const cta = screen.getByRole("button", { name: "查看功能与性能评测" });
    fireEvent.click(cta);
    expect(mocks.openExternalUrl).toHaveBeenCalledTimes(1);
    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://hermesagent.org.cn/wander-memory");
    expect(WANDER_MEMORY_WEBSITE_URL).toBe("https://hermesagent.org.cn/wander-memory");
  });

  it("uses zero box-shadow and tokenized colors for light/dark contrast", () => {
    const css = fs.readFileSync(INTRO_CARD_CSS_PATH, "utf8");
    expect(css).not.toMatch(/box-shadow\s*:/i);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/);
  });
});
