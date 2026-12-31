import type { DemoStore } from "./store";

const FALLBACK_PROVIDER_MODELS = [
  "glm-5.4",
  "glm-5.3",
  "glm-5.3-flash",
  "glm-5.2",
  "glm-4.7",
];

function resolveDemoProviderModels(store: DemoStore, provider: string): string[] {
  const matched = store.modelOptions.providers.find(
    (item) => item.slug === provider || (provider === "zai" && item.slug === "zhipu"),
  );
  return matched?.models?.length ? [...matched.models] : [...FALLBACK_PROVIDER_MODELS];
}

export function handleDemoProviderProbe(store: DemoStore, params: Record<string, unknown>) {
  const provider = String(params.provider ?? "").trim();
  const samples = resolveDemoProviderModels(store, provider).slice(0, 5);
  return {
    ok: true,
    latency_ms: 38,
    model_count: Math.max(samples.length, 8),
    sample_models: samples,
    status_code: 200,
    error: null,
    error_kind: null,
  };
}

export function handleDemoProviderModels(store: DemoStore, params: Record<string, unknown>) {
  const provider = String(params.provider ?? "").trim();
  const models = resolveDemoProviderModels(store, provider);
  return {
    ok: true,
    models,
    model_count: models.length,
    status_code: 200,
    error: null,
    error_kind: null,
  };
}

export function handleDemoConfigSet(store: DemoStore, params: Record<string, unknown>) {
  const key = String(params.key ?? "");
  const value = String(params.value ?? "");
  if (key === "model" && value) {
    const sepIdx = value.indexOf("/");
    const nextProvider = sepIdx > 0 ? value.slice(0, sepIdx) : store.modelInfo.provider;
    const nextModel = sepIdx > 0 ? value.slice(sepIdx + 1) : value;
    store.modelInfo = {
      ...store.modelInfo,
      provider: nextProvider,
      model: nextModel,
    };
    const prevModelCfg =
      store.config.model && typeof store.config.model === "object"
        ? (store.config.model as Record<string, unknown>)
        : {};
    store.config.model = {
      ...prevModelCfg,
      provider: nextProvider,
      default: nextModel,
    };
    return {
      status: "ok",
      key,
      value,
      model: nextModel,
      provider: nextProvider,
      scope: "profile",
    };
  }
  return { status: "ok", key, value, scope: "session" };
}
