// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { PlatformOpenNotice } from "./shared";

afterEach(cleanup);

it("links an open access warning to environment variables", () => {
  render(<MemoryRouter>
    <PlatformOpenNotice platformLabel="IM" unsure={false} gatewayStart={{ onStart: vi.fn(), busy: false }} />
  </MemoryRouter>);
  expect(screen.getByRole("link", { name: "打开环境设置" }).getAttribute("href")).toBe("/env-vars");
});
