// @vitest-environment jsdom

import type { ProfileSummary } from "@hermes/protocol";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fetchJSON, putJSON } from "@/lib/transport";
import {
  SoulStore,
  createMemoryBackend,
  hashSoul,
  resetSoulStoresForTests,
  setSoulStoreBackendForTests,
} from "@/lib/soul-store";

const profileMocks = vi.hoisted(() => ({
  setModelMutate: vi.fn(),
  detachFollowDefaultModel: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useDescribeProfileAuto: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutate: vi.fn(),
  }),
  useSetProfileModel: () => ({
    isPending: false,
    isError: false,
    error: null,
    mutate: profileMocks.setModelMutate,
  }),
  useUpdateProfileDescription: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutate: vi.fn(),
  }),
}));

vi.mock("@/lib/bots/default-chief-of-staff", () => ({
  detachFollowDefaultModel: (...args: unknown[]) => profileMocks.detachFollowDefaultModel(...args),
}));

vi.mock("./profile-model-select", () => ({
  modelChoiceKey: (provider: string, model: string) => `${provider}::${model}`,
  parseModelChoiceKey: (key: string) => {
    const [provider, model] = key.split("::");
    return provider && model ? { provider, model } : null;
  },
  useModelChoices: () => ({
    loading: false,
    choices: [{ key: "deepseek::deepseek-v4-flash", provider: "deepseek", model: "deepseek-v4-flash", label: "DeepSeek V4 Flash" }],
  }),
  ProfileModelSelect: ({ value, onChange }: { value: string; onChange: (next: string) => void }) => (
    <select aria-label="模型选择" value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">请选择</option>
      <option value="deepseek::deepseek-v4-flash">DeepSeek V4 Flash</option>
    </select>
  ),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  postJSON: vi.fn(),
  patchJSON: vi.fn(),
  deleteJSON: vi.fn(),
  raceAbort: vi.fn(),
}));

import { ProfileModelDialog, ProfileSoulDialog } from "./profile-editors";

const profile: ProfileSummary = {
  name: "reviewer",
  path: "/profiles/reviewer",
  is_default: false,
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

let disk: { content: string; exists: boolean };
let backend: ReturnType<typeof createMemoryBackend>;

function renderDialog() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProfileSoulDialog profile={profile} onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetSoulStoresForTests();
  backend = createMemoryBackend();
  setSoulStoreBackendForTests(backend);
  disk = { content: "# reviewer 的人格", exists: true };
  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    if (String(path) === "/api/profiles/reviewer/soul") return { ...disk } as never;
    throw new Error(`unexpected fetch ${path}`);
  });
  vi.mocked(putJSON).mockImplementation(async (path: string, body: unknown) => {
    expect(path).toBe("/api/profiles/reviewer/soul");
    disk = { content: (body as { content: string }).content, exists: true };
    return { ok: true } as never;
  });
});

afterEach(() => {
  cleanup();
  setSoulStoreBackendForTests(null);
});

const textbox = () => screen.getByLabelText("SOUL.md 内容") as HTMLTextAreaElement;

describe("ProfileSoulDialog", () => {
  it("uses the shared persona editor for the selected profile and records history", async () => {
    renderDialog();
    await waitFor(() => expect(textbox().value).toBe("# reviewer 的人格"));
    expect(screen.getByRole("tab", { name: /历史版本/ })).toBeTruthy();

    fireEvent.change(textbox(), { target: { value: "# 新人格" } });
    fireEvent.click(screen.getByRole("button", { name: /保存人格/ }));
    await waitFor(() => expect(disk.content).toBe("# 新人格"));

    const index = await new SoulStore("reviewer", { backend }).loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["profile-dialog", "initial"]);
  });

  it("offers the profile's leftover draft, so closing the dialog never loses edits", async () => {
    await new SoulStore("reviewer", { backend }).writeDraft({
      content: "# 上次没保存",
      baseHash: hashSoul(disk.content),
      updatedAt: Date.now(),
    });
    renderDialog();
    await screen.findByText(/有一份没保存的草稿/);
    fireEvent.click(screen.getByRole("button", { name: "恢复草稿" }));
    expect(textbox().value).toBe("# 上次没保存");
  });
});

describe("ProfileModelDialog", () => {
  it("detaches followDefaultModel when user manually saves an agent model", () => {
    profileMocks.setModelMutate.mockReset();
    profileMocks.detachFollowDefaultModel.mockClear();
    profileMocks.setModelMutate.mockImplementation((_input, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
    });

    const onClose = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ProfileModelDialog
          profile={{ ...profile, name: "chief-of-staff" }}
          onClose={onClose}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("模型选择"), {
      target: { value: "deepseek::deepseek-v4-flash" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(profileMocks.setModelMutate).toHaveBeenCalledWith(
      { name: "chief-of-staff", provider: "deepseek", model: "deepseek-v4-flash" },
      expect.any(Object),
    );
    expect(profileMocks.detachFollowDefaultModel).toHaveBeenCalledWith(
      "chief-of-staff",
      expect.objectContaining({ queryClient: qc }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
