// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import {
  __resetConnectionFenceForTests,
  isConnectionTransitioning,
} from "@/lib/connection-fence";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

import { deleteSessionsInBatches } from "@/lib/session-bulk-ops";
import { ManagedRuntimePanel } from "@/routes/managed-runtime-panel";
import { ConnectionSection } from "@/routes/settings-connection-section";

function setRuntime(config: Record<string, unknown>, desktop?: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
  if (desktop !== undefined) {
    (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = desktop;
  }
}

describe("R3 P0 regression: verify live native destination before releasing transition lock on failed/rejected switch", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    __resetConnectionFenceForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
  });

  it("P0 (/kernel): keeps transition lock engaged when switchToManaged adopts Managed then throws on control-file write", async () => {
    let effectiveMode: "remote" | "managed" = "remote";
    setRuntime(
      {
        connectionMode: "remote",
        apiBaseUrl: "https://remote-a.example",
        managedRuntimeLifecycleState: "stopped",
        managedRuntimeDesiredState: "stopped",
      },
      {
        getManagedRuntimeControl: vi.fn().mockResolvedValue({
          installed: true,
          running: false,
          lifecycleState: "stopped",
          desiredState: "stopped",
        }),
        getRuntimeUpdateStatus: vi.fn().mockResolvedValue(null),
        getConnectionConfig: vi.fn(async () => ({
          mode: "managed",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://remote-a.example",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          remoteSessionSet: false,
          envOverride: false,
          effectiveMode,
        })),
        applyConnectionConfig: vi.fn(async () => {
          // Simulates src/commands/connection.rs:1119-1138: Managed adopted, then control file write throws.
          effectiveMode = "managed";
          throw new Error("desktop_control rename failed: EIO");
        }),
      },
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ConfirmProvider>
          <MemoryRouter initialEntries={["/kernel"]}>
            <ManagedRuntimePanel />
          </MemoryRouter>
        </ConfirmProvider>
      </QueryClientProvider>,
    );

    const switchBtn = await screen.findByRole("button", { name: /启动并切换到内置内核/ });
    fireEvent.click(switchBtn);

    await waitFor(() => {
      expect(screen.getByText(/重新加载|已切换|desktop_control/)).toBeTruthy();
    });

    // Lock MUST stay engaged so a cached Remote row can NEVER delete Managed's matching "dup"
    expect(isConnectionTransitioning()).toBe(true);
    const delRes = await deleteSessionsInBatches([{ id: "dup", profile: "default" }]);
    expect(delRes.abortedByConnectionSwitch).toBe(true);
    expect(transport.fetchJSON).not.toHaveBeenCalled();
    expect(transport.deleteJSON).not.toHaveBeenCalled();
  });

  it("P0 (/settings): keeps lock engaged on post-adoption throw or unconfirmable getConnectionConfig, and releases ONLY when native confirms original backend", async () => {
    // Case 1: Remote -> Managed adopts Managed then throws -> MUST stay locked
    let effectiveMode: "remote" | "managed" = "remote";
    const applyManagedThrow = vi.fn(async () => {
      effectiveMode = "managed";
      throw new Error("desktop_control rename failed");
    });
    setRuntime(
      { connectionMode: "remote", apiBaseUrl: "https://remote-a.example" },
      {
        getConnectionConfig: vi.fn(async () => ({
          mode: "managed",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://remote-a.example",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          remoteSessionSet: false,
          envOverride: false,
          effectiveMode,
        })),
        applyConnectionConfig: applyManagedThrow,
      },
    );

    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = render(
      <QueryClientProvider client={qc1}>
        <MemoryRouter initialEntries={["/settings"]}>
          <ConnectionSection />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const managedBtn = (await screen.findByRole("button", { name: /保存并切回内置内核/ })) as HTMLButtonElement;
    await waitFor(() => expect(managedBtn.disabled).toBe(false));
    fireEvent.click(managedBtn);
    await waitFor(() => expect(applyManagedThrow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/重新加载|已切换|desktop_control/)).toBeTruthy());

    expect(isConnectionTransitioning()).toBe(true);
    const blocked = await deleteSessionsInBatches([{ id: "dup", profile: "default" }]);
    expect(blocked.abortedByConnectionSwitch).toBe(true);
    expect(transport.fetchJSON).not.toHaveBeenCalled();
    first.unmount();

    // Case 2: Same-mode Remote A -> Remote B IPC throw after save_config persisted Remote B -> ambiguous -> MUST stay locked
    __resetConnectionFenceForTests();
    const applySameModeThrow = vi.fn(async () => {
      throw new Error("IPC channel closed after save");
    });
    setRuntime(
      { connectionMode: "remote", apiBaseUrl: "https://remote-a.example" },
      {
        getConnectionConfig: vi.fn(async () => ({
          mode: "remote",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://remote-b.example",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          remoteSessionSet: false,
          envOverride: false,
          effectiveMode: "remote",
        })),
        applyConnectionConfig: applySameModeThrow,
      },
    );

    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const second = render(
      <QueryClientProvider client={qc2}>
        <MemoryRouter initialEntries={["/settings"]}>
          <ConnectionSection />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const remoteBtn = (await screen.findByRole("button", { name: /保存并连接远程 Hermes/ })) as HTMLButtonElement;
    await waitFor(() => expect(remoteBtn.disabled).toBe(false));
    fireEvent.click(remoteBtn);
    await waitFor(() => expect(applySameModeThrow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/重新加载|IPC channel/)).toBeTruthy());
    expect(isConnectionTransitioning()).toBe(true);
    second.unmount();

    // Case 3: Pre-adoption refusal (effectiveMode still "remote" when target was "managed") -> MUST unlock and allow Remote A writes
    __resetConnectionFenceForTests();
    const applyPreAdoptionRefuse = vi.fn(async () => ({
      ok: false,
      mode: "managed",
      error: "本地内核启动失败",
    }));
    setRuntime(
      { connectionMode: "remote", apiBaseUrl: "https://remote-a.example" },
      {
        getConnectionConfig: vi.fn(async () => ({
          mode: "managed",
          localUrl: "http://127.0.0.1:8642",
          remoteUrl: "https://remote-a.example",
          remoteTokenSet: true,
          remoteAuthMode: "token",
          remoteSessionSet: false,
          envOverride: false,
          effectiveMode: "remote",
        })),
        applyConnectionConfig: applyPreAdoptionRefuse,
      },
    );

    const qc3 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc3}>
        <MemoryRouter initialEntries={["/settings"]}>
          <ConnectionSection />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const managedBtn2 = (await screen.findByRole("button", { name: /保存并切回内置内核/ })) as HTMLButtonElement;
    await waitFor(() => expect(managedBtn2.disabled).toBe(false));
    fireEvent.click(managedBtn2);
    await waitFor(() => expect(screen.getByText(/本地内核启动失败/)).toBeTruthy());
    expect(isConnectionTransitioning()).toBe(false);
  });
});
