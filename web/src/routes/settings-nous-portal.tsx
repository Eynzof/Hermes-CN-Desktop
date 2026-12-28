import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationOkResponse, type GatewayModelProvider, type OAuthProvider } from "@hermes/protocol";
import { Button, Select } from "@hermes/shared-ui";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useGateway } from "@/hooks/use-gateway";
import { invalidateModelOptionsCache, refreshModelOptions } from "@/lib/model-options-cache";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import { withProfileQuery } from "@/lib/session-profile";
import { postJSON } from "@/lib/transport";
import { OAuthProvidersSection } from "./settings-oauth-section";
import s from "./settings.module.css";

export function NousPortalPanel({
  account,
  currentModel,
  hideOAuthHeader = false,
  onReauthenticate,
}: {
  account: OAuthProvider;
  currentModel?: string;
  hideOAuthHeader?: boolean;
  onReauthenticate?: () => void;
}) {
  const profile = useActiveProfileName();
  if (!account.status.logged_in) {
    return hideOAuthHeader ? null : <OAuthProvidersSection onlyProvider={account.id} />;
  }
  return (
    <AccountModels
      key={profile}
      profile={profile}
      currentModel={currentModel}
      hideOAuthHeader={hideOAuthHeader}
      onReauthenticate={onReauthenticate}
    />
  );
}

function AccountModels({
  profile,
  currentModel,
  hideOAuthHeader,
  onReauthenticate,
}: {
  profile: string;
  currentModel?: string;
  hideOAuthHeader: boolean;
  onReauthenticate?: () => void;
}) {
  const { getModelOptions, listProviderModels } = useGateway();
  const client = useQueryClient();
  const [selected, setSelected] = useState("");
  const key = ["nous-portal-models", profile];
  const catalog = useQuery({
    queryKey: key,
    queryFn: async () => (await getModelOptions()).providers.find(p => p.slug === "nous") ?? null,
    refetchInterval: query => waitingForAccount(query.state.data) ? 1500 : false,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const refresh = useMutation({
    mutationFn: async () => {
      const result = catalog.data?.catalog_state
        ? await listProviderModels({ provider: "nous", profile }) : undefined;
      invalidateModelOptionsCache();
      const updated = await catalog.refetch({ throwOnError: true });
      if (result && !result.ok && !["reauth", "stale", "error"].includes(String(updated.data?.catalog_state))) {
        throw new Error(result.error || "无法获取 Nous Portal 模型列表");
      }
    },
  });
  const row = catalog.data;
  const models = row?.models ?? [];
  const locked = new Set(Array.isArray(row?.unavailable_models) ? row.unavailable_models : []);
  const pending = waitingForAccount(row);
  const available = (id: string | undefined) => id && models.includes(id) && !locked.has(id);
  const choice = available(selected) ? selected : available(currentModel) ? currentModel! : models.find(m => !locked.has(m)) ?? "";
  const save = useMutation({
    mutationFn: async (model: string) => {
      await postJSON(
        withProfileQuery("/api/model/set", profile),
        { scope: "main", provider: "nous", model },
        MutationOkResponse,
      );
      rememberLastUsedModel({ provider: "nous", providerName: "Nous Portal", model });
      await Promise.all([
        refreshModelOptions(client),
        client.invalidateQueries({ queryKey: ["model-info"] }),
        client.invalidateQueries({ queryKey: ["config"] }),
      ]);
    },
  });
  const error = refresh.error || catalog.error;
  const needsLogin = row?.catalog_state === "reauth";
  const message = needsLogin ? "请重新登录 Nous Portal 后刷新模型列表" : error ? error.message : row?.catalog_state === "error" || row?.catalog_state === "stale"
    ? row.warning || "无法获取 Nous Portal 模型列表" : null;
  return (
    <>
      {!hideOAuthHeader && <OAuthProvidersSection onlyProvider="nous" reauthenticate={needsLogin} />}
      <div className={s.providerDetail}>
        <div className={s.providerDetailHeader}>
          <strong>账号模型</strong>
          <div style={{ display: "flex", gap: 8 }}>
            {hideOAuthHeader && needsLogin && onReauthenticate && (
              <Button variant="solid" tone="accent" size="sm" onClick={onReauthenticate}>重新登录</Button>
            )}
            <Button variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate()}>刷新模型</Button>
          </div>
        </div>
        {message && <p role="status">{message}</p>}
        {catalog.isLoading || row?.catalog_state === "loading" ? <p role="status">正在获取账号模型…</p>
          : models.length ? (
            <>
              <Select aria-label="Nous Portal 账号模型" fullWidth={false} value={choice} onChange={e => setSelected(e.target.value)}>
                {!choice && <option value="">请选择模型</option>}
                {models.map(model => <option key={model} value={model} disabled={locked.has(model)}>
                  {model}{locked.has(model) ? pending ? " · 正在核对权限" : " · 当前套餐不可用" : ""}
                </option>)}
              </Select>
              <Button variant="outline" disabled={!choice || choice === currentModel || save.isPending || Boolean(error) || row?.catalog_state === "error"}
                onClick={() => save.mutate(choice)}>{choice && choice === currentModel ? "正在使用" : "使用此模型"}</Button>
            </>
          ) : !message && <p>这个账号暂无可用模型</p>}
        {save.error && <p role="alert">{save.error.message}</p>}
      </div>
    </>
  );
}

function waitingForAccount(row: GatewayModelProvider | null | undefined) {
  return row?.catalog_state === "loading" || (row?.catalog_state === "ready" &&
    (row.free_tier_pending === true || (row.free_tier === true && row.pricing_pending === true)));
}
