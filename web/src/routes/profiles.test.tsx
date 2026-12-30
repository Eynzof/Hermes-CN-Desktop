// @vitest-environment jsdom

import fs from "node:fs";
import path from "node:path";
import type { ProfileSummary } from "@hermes/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetProfileCustomLabelsForTests,
  readProfileCustomLabels,
} from "@/lib/profile-display";
import {
  createMemoryBackend,
  resetSoulStoresForTests,
  setSoulStoreBackendForTests,
} from "@/lib/soul-store";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { ASSISTANT_AVATAR_KEY, ASSISTANT_DISPLAY_NAME_KEY } from "@/stores/ui";
import { fetchJSON, putJSON } from "@/lib/transport";

const mocks = vi.hoisted(() => ({
  setActiveMutate: vi.fn(),
  updateDescMutateAsync: vi.fn(),
  describeAutoMutate: vi.fn(),
  setModelMutateAsync: vi.fn(),
  deleteMutate: vi.fn(),
  setupCmdMutateAsync: vi.fn(),
  profiles: [] as ProfileSummary[],
  active: "default",
  serverActive: null as { active: string; current: string } | null,
  nativeGateway: false,
  gatewayWebapp: false,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfile: () => ({
    data: mocks.serverActive ?? { active: mocks.active, current: mocks.active },
    error: null,
    isError: false,
    isLoading: false,
  }),
  useActiveProfileName: () => mocks.active,
  useProfiles: () => ({
    data: mocks.profiles,
    error: null,
    isError: false,
    isLoading: false,
  }),
  useProfileSetupCommand: () => ({
    mutateAsync: mocks.setupCmdMutateAsync,
  }),
  useSetActiveProfile: () => ({
    isPending: false,
    mutate: mocks.setActiveMutate,
    variables: undefined,
  }),
  useUpdateProfileDescription: () => ({
    isPending: false,
    isError: false,
    error: null,
    mutateAsync: mocks.updateDescMutateAsync,
  }),
  useDescribeProfileAuto: () => ({
    isPending: false,
    isError: false,
    error: null,
    mutate: mocks.describeAutoMutate,
  }),
  useSetProfileModel: () => ({
    isPending: false,
    isError: false,
    error: null,
    mutateAsync: mocks.setModelMutateAsync,
  }),
  useCreateProfile: () => ({
    isPending: false,
    mutate: vi.fn(),
  }),
  useRenameProfile: () => ({
    isPending: false,
    mutate: vi.fn(),
  }),
  useDeleteProfile: () => ({
    isPending: false,
    mutate: mocks.deleteMutate,
  }),
}));

vi.mock("@/components/profiles/profile-model-select", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/profiles/profile-model-select")>();
  return {
    ...actual,
    useModelChoices: () => ({
      loading: false,
      error: false,
      choices: [
        {
          provider: "deepseek",
          model: "deepseek-v4-pro",
          label: "DeepSeek · deepseek-v4-pro",
          key: actual.modelChoiceKey("deepseek", "deepseek-v4-pro"),
        },
        {
          provider: "custom:strata",
          model: "qwen3.8-flash",
          label: "custom:strata · qwen3.8-flash",
          key: actual.modelChoiceKey("custom:strata", "qwen3.8-flash"),
        },
      ],
    }),
  };
});

vi.mock("@/lib/runtime", () => ({
  runtime: {
    isAttached: () => false,
    isNativeGateway: () => mocks.nativeGateway,
    isGatewayWebapp: () => mocks.gatewayWebapp,
    platform: "darwin",
  },
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  putJSON: vi.fn(),
  postJSON: vi.fn(),
  patchJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

import { ProfileActionsMenu } from "@/components/profiles/profile-actions-menu";
import { ProfileSoulDialog } from "@/components/profiles/profile-editors";
import { ProfilesRoute } from "./profiles";

const defaultProfile: ProfileSummary = {
  name: "default",
  path: "/Users/demo/Library/Application Support/cn.org.hermesagent.desktop/default",
  is_default: true,
  model: "qwen3.8-flash",
  provider: "custom:strata",
  has_env: true,
  skill_count: 66,
  gateway_running: true,
  description: "日常通用协作与系统配置档案。",
  description_auto: false,
  distribution_name: null,
  distribution_version: null,
  distribution_source: null,
  has_alias: false,
};

const archivistProfile: ProfileSummary = {
  name: "archivist",
  path: "/Users/demo/Library/Application Support/cn.org.hermesagent.desktop/profiles/archivist",
  is_default: false,
  model: "deepseek-v4-pro",
  provider: "deepseek",
  has_env: true,
  skill_count: 4,
  gateway_running: true,
  description: "档案沉淀与复盘官：汇总专员产出，沉淀立项纪要与行动清单。",
  description_auto: false,
  distribution_name: null,
  distribution_version: null,
  distribution_source: null,
  has_alias: false,
};

let soulDisk: Record<string, { content: string; exists: boolean }>;

function renderRoute(initialPath = "/profiles") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <ProfilesRoute />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetSoulStoresForTests();
  setSoulStoreBackendForTests(createMemoryBackend());
  mocks.active = "default";
  mocks.serverActive = null;
  mocks.nativeGateway = false;
  mocks.gatewayWebapp = false;
  mocks.profiles = [defaultProfile, archivistProfile];
  mocks.setActiveMutate.mockReset();
  mocks.updateDescMutateAsync.mockReset().mockResolvedValue({ ok: true, description: "" });
  mocks.describeAutoMutate.mockReset();
  mocks.setModelMutateAsync.mockReset().mockResolvedValue({ ok: true });
  mocks.deleteMutate.mockReset();
  mocks.setupCmdMutateAsync.mockReset().mockResolvedValue("hermes --profile archivist");

  soulDisk = {
    default: { content: "# 默认档案人格\n直接、务实、少废话。", exists: true },
    archivist: { content: "# 档案官人格\n负责结构化沉淀纪要与结论。", exists: true },
  };

  vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
    const match = /^\/api\/profiles\/([^/]+)\/soul$/.exec(String(path));
    if (match) {
      const name = decodeURIComponent(match[1]!);
      return { ...(soulDisk[name] ?? { content: "", exists: false }) } as never;
    }
    throw new Error(`unexpected fetchJSON: ${path}`);
  });

  vi.mocked(putJSON).mockImplementation(async (path: string, body: unknown) => {
    const match = /^\/api\/profiles\/([^/]+)\/soul$/.exec(String(path));
    if (match) {
      const name = decodeURIComponent(match[1]!);
      soulDisk[name] = {
        content: (body as { content: string }).content,
        exists: true,
      };
      return { ok: true } as never;
    }
    throw new Error(`unexpected putJSON: ${path}`);
  });
});

afterEach(() => {
  cleanup();
  setSoulStoreBackendForTests(null);
  __resetUiStoreForTests();
  __resetProfileCustomLabelsForTests();
});

describe("ProfilesRoute Master-Detail workbench", () => {
  it("links master list selection to detail editor and hides raw path on list cards", async () => {
    renderRoute();

    const listbox = screen.getByRole("listbox", { name: "所有档案" });
    expect(within(listbox).queryByText(/Application Support/)).toBeNull();

    // 默认选中当前激活档案 default
    await waitFor(() => {
      expect(
        (screen.getByLabelText("人格（SOUL.md）") as HTMLTextAreaElement).value,
      ).toContain("默认档案人格");
    });

    // 点击左侧 archivist，右侧联动加载 archivist 详情与 SOUL.md
    fireEvent.click(within(listbox).getByRole("option", { name: /archivist/ }));

    await waitFor(() => {
      expect(
        (screen.getByLabelText("人格（SOUL.md）") as HTMLTextAreaElement).value,
      ).toContain("档案官人格");
    });
    expect(
      (screen.getByLabelText("职责描述") as HTMLTextAreaElement).value,
    ).toContain("档案沉淀与复盘官");
  });

  it("renders tiered form controls and saves display name, description, and persona together", async () => {
    renderRoute();

    const nameInput = screen.getByLabelText("显示名称") as HTMLInputElement;
    const descTextarea = screen.getByLabelText("职责描述") as HTMLTextAreaElement;
    const soulTextarea = (await screen.findByLabelText("人格（SOUL.md）")) as HTMLTextAreaElement;

    // 控件分层：显示名是单行 input、描述是多行 textarea (>=3 行)、人格是宽敞多行 textarea (>=12 行)
    expect(nameInput.tagName).toBe("INPUT");
    expect(descTextarea.tagName).toBe("TEXTAREA");
    expect(descTextarea.rows).toBeGreaterThanOrEqual(3);
    expect(soulTextarea.tagName).toBe("TEXTAREA");
    expect(soulTextarea.rows).toBeGreaterThanOrEqual(12);

    fireEvent.change(nameInput, { target: { value: "主工作台" } });
    fireEvent.change(descTextarea, { target: { value: "更新后的多行职责简介。" } });
    fireEvent.change(soulTextarea, { target: { value: "# 新人格\n保持清晰与准确。" } });

    expect(screen.getByText("有未保存的更改")).toBeTruthy();
    expect(screen.getByText("已修改：显示名称、职责描述、人格")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /保存更改/ }));

    await waitFor(() => {
      expect(readProfileCustomLabels().default).toBe("主工作台");
      expect(mocks.updateDescMutateAsync).toHaveBeenCalledWith({
        name: "default",
        description: "更新后的多行职责简介。",
      });
      expect(soulDisk.default?.content).toBe("# 新人格\n保持清晰与准确。");
    });
    await screen.findByText(/已保存更改/);
  });

  it("prompts before switching profiles when unsaved edits exist", async () => {
    renderRoute();
    const descTextarea = screen.getByLabelText("职责描述") as HTMLTextAreaElement;
    await screen.findByLabelText("人格（SOUL.md）");

    fireEvent.change(descTextarea, { target: { value: "尚未保存的草稿描述" } });

    const listbox = screen.getByRole("listbox", { name: "所有档案" });
    fireEvent.click(within(listbox).getByRole("option", { name: /archivist/ }));

    // 弹出温和提醒，选择「留在此档案」不丢稿
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("有未保存的更改")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "留在此档案" }));

    expect(descTextarea.value).toBe("尚未保存的草稿描述");

    // 再次切换并选择「放弃更改并切换」
    fireEvent.click(within(listbox).getByRole("option", { name: /archivist/ }));
    const dialog2 = await screen.findByRole("dialog");
    fireEvent.click(within(dialog2).getByRole("button", { name: "放弃更改并切换" }));

    await waitFor(() => {
      expect(
        (screen.getByLabelText("人格（SOUL.md）") as HTMLTextAreaElement).value,
      ).toContain("档案官人格");
    });
  });

  it("handles active profile switch confirmation, error surfacing, and delete confirmation", async () => {
    mocks.setActiveMutate.mockImplementation((_name, options) => {
      options.onError(new Error("native switch rejected"));
    });

    renderRoute("/profiles?profile=archivist");
    await screen.findByLabelText("人格（SOUL.md）");

    // 页面顶部不再霸占巨大的黄色重启横幅，改在切换确认弹窗中简洁提示
    expect(screen.queryByText("切换档案会重启内核。")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "切换为当前档案" }));
    const switchDialog = await screen.findByRole("dialog");
    expect(within(switchDialog).getByText(/载入该档案的模型配置、技能与历史对话/)).toBeTruthy();
    expect(switchDialog.textContent).not.toContain("20–30");

    fireEvent.click(within(switchDialog).getByRole("button", { name: "确认切换" }));
    expect(mocks.setActiveMutate).toHaveBeenCalledWith("archivist", expect.any(Object));
    expect(await screen.findByText(/切换档案失败/)).toBeTruthy();
    expect(screen.queryByText(/native switch rejected/)).toBeNull();

    // 删除档案二次确认
    fireEvent.click(screen.getByRole("button", { name: "删除档案" }));
    const deleteDialog = await screen.findByRole("dialog");
    expect(within(deleteDialog).getByText(/永久删除/)).toBeTruthy();
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "确认删除" }));
    expect(mocks.deleteMutate).toHaveBeenCalledWith("archivist", expect.any(Object));
  });

  it("eliminates standalone '编辑 SOUL.md' copy across the profiles workbench and dialogs", async () => {
    const { container } = renderRoute();
    await screen.findByLabelText("人格（SOUL.md）");
    expect(container.textContent).not.toContain("编辑 SOUL.md");

    // 校验 ProfileSoulDialog 标题已对齐为「编辑人格（SOUL.md）」
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const soulRender = render(
      <QueryClientProvider client={qc}>
        <ProfileSoulDialog profile={archivistProfile} onClose={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(soulRender.getByText("编辑人格（SOUL.md）")).toBeTruthy();

    // 校验遗留 ProfileActionsMenu 文案也已对齐
    render(
      <ProfileActionsMenu
        profile={archivistProfile}
        isActive={false}
        onEditModel={vi.fn()}
        onEditDescription={vi.fn()}
        onEditSoul={vi.fn()}
        onManageSkills={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        fetchSetupCommand={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "archivist 的操作" }));
    expect(await screen.findByRole("menuitem", { name: /编辑人格（SOUL\.md）/ })).toBeTruthy();
  });

  it("derives active/current from activeProfileName in canonical/Webapp mode so switching back to default works (#19)", async () => {
    mocks.nativeGateway = true;
    mocks.gatewayWebapp = true;
    // Simulate soft-switched to `archivist` while server `/api/profiles/active` still reports `default`.
    mocks.active = "archivist";
    mocks.serverActive = { active: "default", current: "default" };

    renderRoute("/profiles?profile=default");
    await screen.findByLabelText("人格（SOUL.md）");

    // Must allow switching back to `default` (not treat `default` as already active).
    fireEvent.click(screen.getByRole("button", { name: "切换为当前档案" }));
    const switchDialog = await screen.findByRole("dialog");
    fireEvent.click(within(switchDialog).getByRole("button", { name: "确认切换" }));
    expect(mocks.setActiveMutate).toHaveBeenCalledWith("default", expect.any(Object));
  });

  it("links to /soul with ?profile= matching the inspected non-active profile", async () => {
    renderRoute("/profiles?profile=archivist");
    await screen.findByLabelText("人格（SOUL.md）");

    const soulLink = screen.getByRole("link", { name: /前往高级人格页/ }) as HTMLAnchorElement;
    expect(soulLink.getAttribute("href")).toBe("/soul?tab=custom&profile=archivist");
  });

  it("uses overwrite:false by default for AI description, requires confirmation to overwrite manual text, and syncs persisted result without fake dirty bar", async () => {
    mocks.describeAutoMutate
      .mockImplementationOnce((_vars, opts) => {
        opts?.onSuccess?.({
          ok: false,
          reason: "profile already has a user-authored description (use --overwrite to replace)",
          description: null,
          description_auto: false,
        });
      })
      .mockImplementationOnce((_vars, opts) => {
        opts?.onSuccess?.({
          ok: true,
          reason: "described",
          description: "AI 生成的新职责描述。",
          description_auto: true,
        });
      });

    renderRoute("/profiles?profile=archivist");
    const descTextarea = screen.getByLabelText("职责描述") as HTMLTextAreaElement;
    await screen.findByLabelText("人格（SOUL.md）");
    const originalDesc = descTextarea.value;

    // Default click must NOT pass overwrite: true.
    fireEvent.click(screen.getByRole("button", { name: "AI 自动生成" }));
    expect(mocks.describeAutoMutate).toHaveBeenNthCalledWith(
      1,
      { name: "archivist", overwrite: false },
      expect.any(Object),
    );
    expect(descTextarea.value).toBe(originalDesc);
    expect(screen.queryByText("有未保存的更改")).toBeNull();

    // Explicit overwrite confirmation triggers overwrite: true and syncs baseline cleanly.
    fireEvent.click(screen.getByRole("button", { name: "确认覆盖并重新生成" }));
    expect(mocks.describeAutoMutate).toHaveBeenNthCalledWith(
      2,
      { name: "archivist", overwrite: true },
      expect.any(Object),
    );
    expect(descTextarea.value).toBe("AI 生成的新职责描述。");
    expect(screen.queryByText("有未保存的更改")).toBeNull();
    expect(screen.getByText(/已由 AI 生成并写入档案配置/)).toBeTruthy();

    // Editing after AI apply and discarding reverts to the persisted AI text, not stale baseline.
    fireEvent.change(descTextarea, { target: { value: "临时编辑" } });
    expect(screen.getByText("有未保存的更改")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "放弃更改" }));
    expect(descTextarea.value).toBe("AI 生成的新职责描述。");
  });

  it("disables slug rename on the currently active non-default profile with an explicit hint", async () => {
    mocks.active = "archivist";
    renderRoute("/profiles?profile=archivist");
    await screen.findByLabelText("人格（SOUL.md）");

    const renameBtn = screen.getByRole("button", { name: "修改目录标识" }) as HTMLButtonElement;
    expect(renameBtn.disabled).toBe(true);
    expect(renameBtn.title).toContain("正在使用的档案不能修改目录标识");
    expect(screen.getByText(/正在使用的档案不能修改目录标识/)).toBeTruthy();

    // Switching active profile away re-enables slug rename for archivist.
    cleanup();
    mocks.active = "default";
    renderRoute("/profiles?profile=archivist");
    await screen.findByLabelText("人格（SOUL.md）");
    expect((screen.getByRole("button", { name: "修改目录标识" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("displays custom assistant name and Data URL avatar for default across master list, header, and basic form without clobbering", async () => {
    const avatar = "data:image/png;base64,iVBORw0KGgo=";
    writeUiValue(ASSISTANT_DISPLAY_NAME_KEY, "Claudia");
    writeUiValue(ASSISTANT_AVATAR_KEY, avatar);

    renderRoute();
    await screen.findByLabelText("人格（SOUL.md）");

    // 左侧列表项展示 Claudia 与自定义头像
    const listbox = screen.getByRole("listbox", { name: "所有档案" });
    const defaultOption = within(listbox).getByRole("option", { name: /Claudia/ });
    expect(defaultOption.textContent).toContain("Claudia");
    expect(defaultOption.textContent).toContain("default");
    expect(defaultOption.querySelector("img")?.getAttribute("src")).toBe(avatar);

    // 右侧身份头展示 Claudia 与自定义头像
    const detailPane = screen.getByLabelText("Claudia 档案详情");
    expect(within(detailPane).getByRole("heading", { level: 2, name: "Claudia" })).toBeTruthy();
    expect(detailPane.querySelector("header img")?.getAttribute("src")).toBe(avatar);

    // 仅编辑职责描述不覆盖 customLabels.default
    const nameInput = screen.getByLabelText("显示名称") as HTMLInputElement;
    expect(nameInput.value).toBe("Claudia");
    const descTextarea = screen.getByLabelText("职责描述") as HTMLTextAreaElement;
    fireEvent.change(descTextarea, { target: { value: "只改简介不改名字" } });
    fireEvent.click(screen.getByRole("button", { name: /保存更改/ }));
    await waitFor(() => {
      expect(mocks.updateDescMutateAsync).toHaveBeenCalledWith({
        name: "default",
        description: "只改简介不改名字",
      });
    });
    expect(readProfileCustomLabels().default).toBeUndefined();

    // 手动在基本信息中将默认档案改为「默认档案」后不会回弹成 Claudia，且头像仍保留
    fireEvent.change(nameInput, { target: { value: "默认档案" } });
    fireEvent.click(screen.getByRole("button", { name: /保存更改/ }));
    await waitFor(() => {
      expect(readProfileCustomLabels().default).toBe("默认档案");
      expect(screen.getByRole("heading", { level: 2, name: "默认档案" })).toBeTruthy();
    });
    expect(nameInput.value).toBe("默认档案");
    expect(screen.getByLabelText("默认档案 档案详情").querySelector("header img")?.getAttribute("src")).toBe(avatar);

    // 左侧列表行弹性压缩优先级：主标题优先完整显示，次级 slug 以 flex-basis: 0 先收缩省略
    const listCss = fs.readFileSync(
      path.resolve(import.meta.dirname, "../components/profiles/profile-list-pane.module.css"),
      "utf8",
    );
    const titleBlock = listCss.match(/\.listItemTitle\s*\{[^}]*\}/)?.[0] ?? "";
    const slugBlock = listCss.match(/\.listItemSlug\s*\{[^}]*\}/)?.[0] ?? "";
    expect(titleBlock).toContain("flex: 0 1 auto;");
    expect(slugBlock).toContain("flex: 1 1 0;");
  });
});
