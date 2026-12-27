// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { GooseComposer } from "./goose-composer";
import { useSaveConfig } from "@/hooks/use-config";
import { modelOptionsQueryKey, useModelOptions } from "@/hooks/use-model-options";
import { getCachedModelOptions, invalidateModelOptionsCache } from "@/lib/model-options-cache";

const rpc = vi.hoisted(() => vi.fn<() => Promise<ModelOptionsResult>>());
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ getModelOptions: () => getCachedModelOptions(undefined, rpc) }),
}));
vi.mock("@/lib/transport", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/transport")>(),
  putJSON: vi.fn().mockResolvedValue({ ok: true }),
}));
afterEach(() => { cleanup(); rpc.mockReset(); invalidateModelOptionsCache(); });

const provider = (id: string) => ({
  slug: `custom:${id}`, name: id, authenticated: true, models: [id],
});
const old = { providers: [provider("old")] } as ModelOptionsResult;
const fresh = { providers: [provider("fresh")] } as ModelOptionsResult;
function Surface() {
  const query = useModelOptions();
  const save = useSaveConfig();
  return <>
    <button onClick={() => save.mutate({})}>保存服务商</button>
    <output>{save.isSuccess ? "已保存" : ""}</output>
    <GooseComposer modelPicker={{ initialOptions: query.data ?? null,
      loadOptions: () => getCachedModelOptions(undefined, rpc), onSelect: async () => {} }} />
  </>;
}

it.each(["旧请求先返回", "新请求先返回"])("保存模型服务商时不会显示上次请求的目录：%s", async order => {
  let finishOld!: (value: ModelOptionsResult) => void;
  let finishFresh!: (value: ModelOptionsResult) => void;
  rpc.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishFresh = resolve; }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter><Surface /></MemoryRouter></QueryClientProvider>);
  const oldRow = () => screen.queryByRole("option", { name: / 的 old$/ });
  const newRow = () => screen.queryByRole("option", { name: / 的 fresh$/ });
  try {
    fireEvent.click(screen.getByRole("button", { name: /^模型/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    // Saving in Settings invalidates the same catalog used by an already open picker.
    fireEvent.click(screen.getByText("保存服务商"));
    await screen.findByText("已保存");
    if (order === "旧请求先返回") {
      await act(async () => { finishOld(old); });
      await waitFor(() => expect(oldRow()).toBeNull());
      expect(client.getQueryData(modelOptionsQueryKey("default"))).not.toEqual(old);
    }
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2));
    await act(async () => { finishFresh(fresh); });
    await waitFor(() => expect(newRow()).toBeTruthy());
    if (order === "新请求先返回") await act(async () => { finishOld(old); });
    expect(oldRow()).toBeNull();
    expect(newRow()).toBeTruthy();
    expect(client.getQueryData(modelOptionsQueryKey("default"))).toEqual(fresh);
    expect(await getCachedModelOptions(undefined, rpc)).toEqual(fresh);
    expect(rpc).toHaveBeenCalledTimes(2);
  } finally { view.unmount(); client.clear(); }
});
