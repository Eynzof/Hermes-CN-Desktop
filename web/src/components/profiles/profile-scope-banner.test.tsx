// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProfileScopeBanner } from "./profile-scope-banner";

afterEach(cleanup);

describe("ProfileScopeBanner (H366)", () => {
  function renderBanner(onSelect = vi.fn()) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return {
      onSelect,
      ...render(
        <QueryClientProvider client={qc}>
          <ProfileScopeBanner
            scope="coder"
            profileNames={["default", "coder", "research"]}
            onSelect={onSelect}
          />
        </QueryClientProvider>,
      ),
    };
  }

  it("renders Alert + Select + shared-ui Button and supports profile switching and exit", () => {
    const { onSelect } = renderBanner();
    const banner = screen.getByTestId("profile-scope-banner");
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.getAttribute("data-tone")).toBe("warning");
    expect(banner.getAttribute("data-layout")).toBe("inline");

    const select = screen.getByLabelText("切换管理范围") as HTMLSelectElement;
    expect(select.value).toBe("coder");
    fireEvent.change(select, { target: { value: "research" } });
    expect(onSelect).toHaveBeenCalledWith("research");

    const exitBtn = screen.getByRole("button", { name: "退出管理" });
    expect(exitBtn.getAttribute("data-variant")).toBe("outline");
    expect(exitBtn.getAttribute("data-size")).toBe("sm");
    fireEvent.click(exitBtn);
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("keeps profile label on UI font instead of forcing monospace on Chinese labels for clean baseline alignment", () => {
    const css = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "profiles.module.css"),
      "utf8",
    );
    expect(css).not.toMatch(/\.scopeText\s+strong\s*\{[^}]*--h-font-mono/s);
    expect(css).not.toContain(".scopeExit");
  });
});
