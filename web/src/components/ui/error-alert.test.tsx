// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ErrorAlert } from "./error-alert";
import { HttpError } from "@/lib/http-error";

describe("ErrorAlert", () => {
  it("renders Chinese summary in primary view and hides raw English behind collapsible details", () => {
    const err = new HttpError({
      status: 500,
      method: "PUT",
      path: "/api/config",
      rawBody: '{"detail":"unexpected sqlite lock timeout"}',
    });
    render(<ErrorAlert error={err} action="保存配置" data-testid="save-err" />);

    const alert = screen.getByTestId("save-err");
    expect(alert.textContent).toContain("保存配置失败：服务暂时不可用，请稍后重试");
    expect(screen.getByText("查看技术详情")).toBeTruthy();
    const rawPre = alert.querySelector("[data-raw='true']");
    expect(rawPre?.textContent).toContain("unexpected sqlite lock timeout");
  });
});
