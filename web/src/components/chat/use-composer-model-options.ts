import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ModelOptionsResult } from "@hermes/protocol";
import {
  clearCachedModelOptionsValues,
  hasModelOptionsFallbackWarning,
  MODEL_OPTIONS_FALLBACK_TTL_MS,
  subscribeModelOptionsInvalidation,
} from "@/lib/model-options-cache";
import { formatOperationError } from "@/lib/error-normalizer";

function messageFromError(error: unknown): string {
  return formatOperationError(error, "加载模型列表", "connection");
}

interface UseComposerModelOptionsArgs {
  initialOptions?: ModelOptionsResult | null;
  loadOptions?: () => Promise<ModelOptionsResult>;
  disabled: boolean;
  pickerOpen: boolean;
  /** Owning profile scope; changing it forces a full options reset even when initialOptions stays null. */
  scopeKey?: string;
}

export function useComposerModelOptions({
  initialOptions = null,
  loadOptions: loader,
  disabled,
  pickerOpen,
  scopeKey,
}: UseComposerModelOptionsArgs) {
  const [modelOptions, setModelOptions] = useState<ModelOptionsResult | null>(initialOptions);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelRefreshing, setModelRefreshing] = useState(false);
  const [modelError, setModelError] = useState("");
  const modelLoadPromiseRef = useRef<Promise<ModelOptionsResult> | null>(null);
  const modelOptionsAtRef = useRef<number>(initialOptions ? Date.now() : 0);

  const fetchModelOptions = useCallback(async (
    force = false,
    opts?: { silent?: boolean; bypassCache?: boolean },
  ) => {
    if (!loader) return modelOptions;
    if (!force && modelOptions) return modelOptions;
    if (!force && modelLoadPromiseRef.current) return modelLoadPromiseRef.current.catch(() => null);

    if (opts?.bypassCache ?? force) clearCachedModelOptionsValues();
    if (modelOptions) setModelRefreshing(true);
    else setModelLoading(true);
    if (!opts?.silent) setModelError("");

    const promise = loader()
      .then((options) => {
        if (modelLoadPromiseRef.current === promise) {
          modelOptionsAtRef.current = Date.now();
          setModelOptions(options);
        }
        return options;
      })
      .catch((error) => {
        if (modelLoadPromiseRef.current === promise && !opts?.silent) {
          setModelError(messageFromError(error));
        }
        throw error;
      })
      .finally(() => {
        if (modelLoadPromiseRef.current !== promise) return;
        modelLoadPromiseRef.current = null;
        setModelLoading(false);
        setModelRefreshing(false);
      });
    modelLoadPromiseRef.current = promise;
    try {
      return await promise;
    } catch {
      return null;
    }
  }, [loader, modelOptions]);

  const loadModelOptions = useCallback(() => fetchModelOptions(false), [fetchModelOptions]);
  const refreshOnPickerOpen = useCallback(() => {
    if (
      modelOptions &&
      hasModelOptionsFallbackWarning(modelOptions) &&
      Date.now() - modelOptionsAtRef.current >= MODEL_OPTIONS_FALLBACK_TTL_MS
    ) {
      return fetchModelOptions(true, { silent: true, bypassCache: false });
    }
    return loadModelOptions();
  }, [fetchModelOptions, loadModelOptions, modelOptions]);

  const pickerOpenRef = useRef(pickerOpen);
  pickerOpenRef.current = pickerOpen;
  const fetchModelOptionsRef = useRef(fetchModelOptions);
  fetchModelOptionsRef.current = fetchModelOptions;

  useEffect(() => {
    return subscribeModelOptionsInvalidation(() => {
      modelLoadPromiseRef.current = null;
      modelOptionsAtRef.current = 0;
      setModelOptions(null);
      setModelLoading(false);
      setModelRefreshing(false);
      if (pickerOpenRef.current) void fetchModelOptionsRef.current(true);
    });
  }, []);

  useEffect(() => {
    if (!loader || disabled) return;
    if (modelOptions || modelLoadPromiseRef.current) return;

    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let idleId: number | undefined;
    const run = () => {
      if (!cancelled) void loadModelOptions();
    };

    if ("requestIdleCallback" in window) {
      idleId = window.requestIdleCallback(run, { timeout: 1200 });
    } else {
      timeoutId = setTimeout(run, 250);
    }

    return () => {
      cancelled = true;
      if (idleId !== undefined) window.cancelIdleCallback(idleId);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    };
  }, [disabled, loadModelOptions, loader, modelOptions]);

  const prevQueryOptionsRef = useRef(initialOptions);
  const prevScopeKeyRef = useRef(scopeKey);
  useLayoutEffect(() => {
    const prev = prevQueryOptionsRef.current;
    const prevScope = prevScopeKeyRef.current;
    prevQueryOptionsRef.current = initialOptions;
    prevScopeKeyRef.current = scopeKey;
    const scopeChanged = scopeKey !== prevScope;
    if (!scopeChanged && initialOptions === prev) return;
    if (scopeChanged) {
      modelLoadPromiseRef.current = null;
      modelOptionsAtRef.current = initialOptions ? Date.now() : 0;
      setModelLoading(false);
      setModelRefreshing(false);
      setModelError("");
      setModelOptions(initialOptions);
      return;
    }
    if (initialOptions !== null) {
      // A refreshed catalog supersedes any load started against the previous config.
      modelLoadPromiseRef.current = null;
      modelOptionsAtRef.current = Date.now();
      setModelLoading(false);
      setModelRefreshing(false);
      setModelOptions(initialOptions);
    } else if (!modelLoadPromiseRef.current) {
      modelOptionsAtRef.current = 0;
      setModelOptions(null);
    }
  }, [initialOptions, scopeKey]);

  return {
    modelOptions,
    modelLoading,
    modelRefreshing,
    modelError,
    setModelError,
    fetchModelOptions,
    loadModelOptions,
    refreshOnPickerOpen,
  };
}
