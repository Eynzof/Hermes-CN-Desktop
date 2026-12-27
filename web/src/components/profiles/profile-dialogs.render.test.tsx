// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfileSummary } from "@hermes/protocol";
import {
  __resetProfileCustomLabelsForTests,
  readProfileCustomLabels,
  setProfileCustomLabel,
} from "@/lib/profile-display";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { ProfileCreateDialog, ProfileRenameDialog } from "./profile-dialogs";

const mocks = vi.hoisted(() => ({
  createMutate: vi.fn(),
  renameMutate: vi.fn(),
  deleteMutate: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useCreateProfile: () => ({ mutate: mocks.createMutate, isPending: false }),
  useRenameProfile: () => ({ mutate: mocks.renameMutate, isPending: false }),
  useDeleteProfile: () => ({ mutate: mocks.deleteMutate, isPending: false }),
}));

vi.mock("./profile-model-select", () => ({
  useModelChoices: () => ({ choices: [], loading: false }),
  parseModelChoiceKey: () => null,
  ProfileModelSelect: () => <div data-testid="model-select" />,
}));

function makeProfile(name: string, isDefault = false): ProfileSummary {
  return {
    name,
    path: `/profiles/${name}`,
    is_default: isDefault,
    model: null,
    provider: null,
    has_env: false,
    skill_count: 0,
    gateway_running: false,
    description: "",
    description_auto: false,
    distribution_name: null,
    distribution_version: null,
    distribution_source: null,
    has_alias: false,
  };
}

function renderWithQuery(node: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

describe("ProfileCreateDialog & ProfileRenameDialog Chinese support", () => {
  beforeEach(() => {
    mocks.createMutate.mockReset();
    mocks.renameMutate.mockReset();
    mocks.deleteMutate.mockReset();
  });

  afterEach(() => {
    cleanup();
    __resetUiStoreForTests();
    __resetProfileCustomLabelsForTests();
  });

  it("auto-generates safe ASCII slug when creating a profile with a Chinese display name", () => {
    const onClose = vi.fn();
    mocks.createMutate.mockImplementation((_body, opts) => opts?.onSuccess?.());
    renderWithQuery(
      <ProfileCreateDialog
        profiles={[makeProfile("default", true)]}
        onClose={onClose}
      />,
    );

    const input = screen.getByPlaceholderText(/例如 work \/ sandbox/);
    fireEvent.change(input, { target: { value: "我的工作助手" } });
    expect(screen.getByText("work-assistant")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "创建" }));

    expect(mocks.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "work-assistant" }),
      expect.any(Object),
    );
    expect(readProfileCustomLabels()["work-assistant"]).toBe("我的工作助手");
    expect(onClose).toHaveBeenCalled();
  });

  it("allows editing the auto-generated slug preview before submitting", () => {
    const onClose = vi.fn();
    mocks.createMutate.mockImplementation((_body, opts) => opts?.onSuccess?.());
    renderWithQuery(
      <ProfileCreateDialog
        profiles={[makeProfile("default", true)]}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText(/例如 work \/ sandbox/), {
      target: { value: "代码审查专员" },
    });
    fireEvent.click(screen.getByRole("button", { name: "微调标识" }));
    fireEvent.change(screen.getByLabelText("底层目录标识"), {
      target: { value: "code-reviewer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));

    expect(mocks.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ name: "code-reviewer" }),
      expect.any(Object),
    );
    expect(readProfileCustomLabels()["code-reviewer"]).toBe("代码审查专员");
  });

  it("renames a profile display label in Chinese without mutating the Core directory", () => {
    const onClose = vi.fn();
    renderWithQuery(
      <ProfileRenameDialog
        profile={makeProfile("cfo")}
        existingNames={["default", "cfo"]}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "财务总管" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(mocks.renameMutate).not.toHaveBeenCalled();
    expect(readProfileCustomLabels().cfo).toBe("财务总管");
    expect(onClose).toHaveBeenCalled();
  });

  it("supports renaming the underlying ASCII slug and cleans stale custom label", () => {
    const onClose = vi.fn();
    setProfileCustomLabel("work", "旧中文名");
    mocks.renameMutate.mockImplementation((_input, opts) => opts?.onSuccess?.());
    renderWithQuery(
      <ProfileRenameDialog
        profile={makeProfile("work")}
        existingNames={["default", "work"]}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "work-v2" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(mocks.renameMutate).toHaveBeenCalledWith(
      { name: "work", newName: "work-v2" },
      expect.any(Object),
    );
    expect(readProfileCustomLabels().work).toBeUndefined();
    expect(onClose).toHaveBeenCalled();
  });
});
