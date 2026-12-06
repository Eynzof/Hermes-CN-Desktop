// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ModelOptionsResult } from "@hermes/protocol";
import { ModelPickerPanel } from "@/components/chat/goose-composer-model-picker";
import { backendScopeKey } from "./model-options-cache";
import {
  clearProviderListings, isMissingFromListing, PROVIDER_LIST_TTL_MS,
  providerListingRoute, recordProviderListing, useProviderListings,
} from "./provider-listings";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const slug = "custom:team";
const url = "https://team.example/v1";
const route = providerListingRoute(backendScopeKey(), "default", slug, url);
const entry = { models: { old: { context_length: 32768 }, kept: {}, Old: {} } };

it("将成功或空的服务端列表绑定到已保存的账号、路径和档案，过期或失败就撤下标记", async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const missing = (id: string, scope = route, saved = entry) => isMissingFromListing(
    client.getQueryData<ReturnType<typeof useProviderListings>>(["explicit-provider-listings"]) ?? {}, scope, saved, id,
  );
  client.setQueryData(["provider-models", slug], { models: ["kept"] });
  expect(missing("old")).toBe(false);
  await recordProviderListing(client, route, entry, async () => ["kept", "Old"]);
  expect(missing("old")).toBe(true);
  expect(missing("kept")).toBe(false);
  expect(missing("Old")).toBe(false);
  expect(missing("uncataloged")).toBe(false);
  expect(missing("old", route, { ...entry })).toBe(false);
  expect(missing("old", providerListingRoute(backendScopeKey(), "other", slug, url))).toBe(false);
  expect(missing("old", providerListingRoute(backendScopeKey(), "default", slug, url + "/other"))).toBe(false);
  await recordProviderListing(client, route, entry, async () => { throw Error("HTTP 503"); });
  expect(missing("old")).toBe(false);
  await recordProviderListing(client, route, entry, async () => []);
  expect(missing("kept")).toBe(true);
  vi.advanceTimersByTime(PROVIDER_LIST_TTL_MS);
  expect(missing("kept")).toBe(false);

  let finish!: (ids: string[]) => void;
  const pending = recordProviderListing(client, route, entry, () => new Promise(resolve => { finish = resolve; }));
  clearProviderListings(client);
  finish([]);
  await pending;
  expect(missing("old")).toBe(false);
  expect(entry.models.old.context_length).toBe(32768);
});

it("聊天菜单只标记已经显示的模型，撤下验证结果后当前模型恢复普通提示", async () => {
  const client = new QueryClient();
  client.setQueryData(["config", "default"], { providers: { [slug]: entry } });
  const options = { provider: slug, model: "kept", providers: [
    { slug, name: "Team", api_url: url, authenticated: true, models: ["kept"] },
  ] } as ModelOptionsResult;
  const panel = (model: string, catalog = options) => <QueryClientProvider client={client}><ModelPickerPanel
    modelSearch="" onSearchChange={() => {}} loading={false} error="" modelOptions={catalog}
    selected={{ model, provider: slug }} switchingModel={false} onSelectModel={() => {}} onClose={() => {}}
  /></QueryClientProvider>;
  const view = render(panel("old"));
  const row = () => within(screen.getByRole("option", { name: "切换到 Team 的 old" }));
  expect(row().getByText("当前")).toBeTruthy();
  await act(() => recordProviderListing(client, route, entry, async () => ["kept"]));
  await waitFor(() => expect(row().getByText("当前（服务商未列出）")).toBeTruthy());
  view.rerender(panel("kept"));
  expect(screen.queryByRole("option", { name: "切换到 Team 的 old" })).toBeNull();
  const cachedCatalog = { ...options, providers: [{ ...options.providers[0], models: ["kept", "old"] }] };
  view.rerender(panel("kept", cachedCatalog));
  expect(row().getByText("已配置（服务商未列出）")).toBeTruthy();
  view.rerender(panel("old"));
  await act(() => recordProviderListing(client, route, entry, async () => { throw Error("HTTP 503"); }));
  await waitFor(() => expect(row().getByText("当前")).toBeTruthy());
});
