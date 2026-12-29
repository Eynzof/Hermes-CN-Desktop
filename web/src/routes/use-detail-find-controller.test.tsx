// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { PreviewPanel } from "@/lib/preview-rail";
import { useDetailFindController } from "./use-detail-find-controller";

function FindHarness({ taskId }: { taskId: string }) {
  const [panel, setPanel] = useState<PreviewPanel | null>(null);
  const loc = useLocation();
  const find = useDetailFindController({
    taskId,
    previewPanel: panel,
    selectPreviewPanel: setPanel,
    togglePreviewPanel: () => setPanel((p) => (p ? null : "find")),
  });
  return (
    <div>
      <output data-testid="find-panel">{panel ?? "closed"}</output>
      <output data-testid="find-query">{find.query}</output>
      <output data-testid="find-location">{`${loc.pathname}${loc.search}`}</output>
    </div>
  );
}

describe("useDetailFindController ?find= deep-link", () => {
  afterEach(() => {
    cleanup();
  });

  it("activates in-page find with query from ?find= and strips ?find= while preserving ?profile=", async () => {
    render(
      <MemoryRouter initialEntries={["/tasks/sess-42?profile=work&find=postgres"]}>
        <FindHarness taskId="sess-42" />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("find-panel").textContent).toBe("find");
      expect(screen.getByTestId("find-query").textContent).toBe("postgres");
      expect(screen.getByTestId("find-location").textContent).toBe("/tasks/sess-42?profile=work");
    });
  });

  it("leaves find closed when no ?find= query param is present", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/sess-42"]}>
        <FindHarness taskId="sess-42" />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("find-panel").textContent).toBe("closed");
    expect(screen.getByTestId("find-query").textContent).toBe("");
  });
});
