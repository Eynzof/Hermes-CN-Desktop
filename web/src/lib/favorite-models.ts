import { useEffect, useState } from "react";
import { modelUsageKey } from "@/lib/model-usage-log";
import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";

// 用户收藏的模型，按收藏的先后排列。只记「服务商:模型」，和「最近」用同一种
// key；服务商暂时不可用时留着记录，恢复后自动出现。

const STORAGE_KEY = "hermes:favorite-models";

export function readFavoriteModels(): string[] {
  const value = readUiValue<unknown>(STORAGE_KEY, []);
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === "string") : [];
}

export function toggleFavoriteModel(provider: string, model: string): void {
  const key = modelUsageKey(provider, model);
  const current = readFavoriteModels();
  writeUiValue(STORAGE_KEY, current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
}

export function useFavoriteModels(): string[] {
  const [keys, setKeys] = useState(readFavoriteModels);
  useEffect(() => subscribeUiKey(STORAGE_KEY, () => setKeys(readFavoriteModels())), []);
  return keys;
}
