export const WORKBENCH_DISPLAY_MODE_KEY = "hermes.workbench.display-mode.v1";
export const WORKBENCH_SORT_MODE_KEY = "hermes.workbench.sort-mode.v1";

export type WorkbenchDisplayMode = "standard" | "compact";
export type WorkbenchSortMode = "manual" | "recent";

export function normalizeWorkbenchDisplayMode(value: unknown): WorkbenchDisplayMode {
  return value === "compact" ? "compact" : "standard";
}

export function normalizeWorkbenchSortMode(value: unknown): WorkbenchSortMode {
  return value === "recent" ? "recent" : "manual";
}

export function readWorkbenchDisplayMode(): WorkbenchDisplayMode {
  if (typeof window === "undefined") return "standard";
  try {
    return normalizeWorkbenchDisplayMode(window.localStorage.getItem(WORKBENCH_DISPLAY_MODE_KEY));
  } catch {
    return "standard";
  }
}

export function writeWorkbenchDisplayMode(mode: WorkbenchDisplayMode): WorkbenchDisplayMode {
  const normalized = normalizeWorkbenchDisplayMode(mode);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(WORKBENCH_DISPLAY_MODE_KEY, normalized);
    } catch {}
  }
  return normalized;
}

export function readWorkbenchSortMode(): WorkbenchSortMode {
  if (typeof window === "undefined") return "manual";
  try {
    return normalizeWorkbenchSortMode(window.localStorage.getItem(WORKBENCH_SORT_MODE_KEY));
  } catch {
    return "manual";
  }
}

export function writeWorkbenchSortMode(mode: WorkbenchSortMode): WorkbenchSortMode {
  const normalized = normalizeWorkbenchSortMode(mode);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(WORKBENCH_SORT_MODE_KEY, normalized);
    } catch {}
  }
  return normalized;
}

export function __resetWorkbenchViewPrefsForTests(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORKBENCH_DISPLAY_MODE_KEY);
    window.localStorage.removeItem(WORKBENCH_SORT_MODE_KEY);
  } catch {}
}
