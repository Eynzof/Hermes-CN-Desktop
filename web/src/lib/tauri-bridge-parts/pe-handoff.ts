// Zero-dependency PE mode cold-start handoff helpers.
// Kept free of @hermes/protocol / zod so the initial bootstrap entry bundle
// (main.tsx + bootstrap-overlay.ts) stays lightweight.

export const FORCE_PE_SESSION_KEY = "hermes-force-pe";

export interface PeColdStartContext {
  summary: string;
  frontendError?: string;
  stage?: string;
  exitCode?: number;
  forced?: boolean;
}

let coldStartContext: PeColdStartContext | null = null;

export function setPeColdStartContext(context: PeColdStartContext | null): void {
  coldStartContext = context;
}

export function getPeColdStartContext(): PeColdStartContext | null {
  return coldStartContext;
}

export function clearPeColdStartContext(): void {
  coldStartContext = null;
}

export function markForcePeNextReload(): void {
  try {
    window.sessionStorage?.setItem(FORCE_PE_SESSION_KEY, "1");
  } catch {
    // Storage may be blocked in restricted webviews; reload still proceeds.
  }
}

export function consumeForcePeFlag(): boolean {
  try {
    const flag = window.sessionStorage?.getItem(FORCE_PE_SESSION_KEY);
    if (flag === "1") {
      window.sessionStorage.removeItem(FORCE_PE_SESSION_KEY);
      return true;
    }
  } catch {
    // Ignore storage access failures during bootstrap.
  }
  return false;
}
