import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

interface ShellToolbarSlotContextValue {
  trailingSlot: HTMLDivElement | null;
  setTrailingSlot: (el: HTMLDivElement | null) => void;
}

const ShellToolbarSlotContext = createContext<ShellToolbarSlotContextValue | null>(null);

export function ShellToolbarSlotProvider({ children }: { children: ReactNode }) {
  const [trailingSlot, setTrailingSlot] = useState<HTMLDivElement | null>(null);
  const value = useMemo(
    () => ({ trailingSlot, setTrailingSlot }),
    [trailingSlot],
  );
  return (
    <ShellToolbarSlotContext.Provider value={value}>
      {children}
    </ShellToolbarSlotContext.Provider>
  );
}

export function useShellToolbarSlot(): ShellToolbarSlotContextValue | null {
  return useContext(ShellToolbarSlotContext);
}
