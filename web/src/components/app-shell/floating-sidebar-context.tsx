import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAtom } from "jotai";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { registerGlobalShortcut } from "@/lib/shortcut-registry";

export const FLOATING_SIDEBAR_CLOSE_DELAY_MS = 200;

export interface FloatingSidebarContextValue {
  /** True when Rail 2 is fixed/docked side-by-side with the main canvas. */
  pinned: boolean;
  /** True when unpinned and the floating card is currently revealed. */
  floatingOpen: boolean;
  /** True whenever Rail 2 content is visibly displayed (pinned OR floatingOpen). */
  paneVisible: boolean;
  /** Pin Rail 2 back into docked mode. */
  pin: () => void;
  /** Unpin Rail 2 into floating card mode. Keeps card open if cursor is inside. */
  unpin: (options?: { keepOpen?: boolean }) => void;
  /** Toggle between docked and floating card mode. */
  togglePinned: (options?: { keepOpenOnUnpin?: boolean }) => void;
  /** Explicitly reveal floating card (e.g., when switching Rail 1 tab while unpinned). */
  openFloating: () => void;
  /** Immediately collapse floating card when unpinned (respects active locks unless forced). */
  closeFloating: (force?: boolean) => void;
  /** Hover handlers wired on the Rail 1 + Rail 2 interactive zone. */
  handleZoneMouseEnter: () => void;
  handleZoneMouseLeave: () => void;
  /** Keep the floating card locked open while menus, popovers, search focus, or DnD are active. */
  setLock: (key: string, locked: boolean) => void;
  /** True if any interactive lock is currently held. */
  hasActiveLock: boolean;
}

const NOOP = () => {};

const DEFAULT_CONTEXT: FloatingSidebarContextValue = {
  pinned: true,
  floatingOpen: false,
  paneVisible: true,
  pin: NOOP,
  unpin: NOOP,
  togglePinned: NOOP,
  openFloating: NOOP,
  closeFloating: NOOP,
  handleZoneMouseEnter: NOOP,
  handleZoneMouseLeave: NOOP,
  setLock: NOOP,
  hasActiveLock: false,
};

const FloatingSidebarContext = createContext<FloatingSidebarContextValue>(DEFAULT_CONTEXT);

export interface FloatingSidebarProviderProps {
  children: ReactNode;
  /** Optional ref to the sidebar DOM element to check for focused inputs / open triggers. */
  zoneRef?: React.RefObject<HTMLElement | null>;
}

export function FloatingSidebarProvider({ children, zoneRef }: FloatingSidebarProviderProps) {
  const [pinned, setPinned] = useAtom(appSidebarVisibleAtom);
  const [floatingOpen, setFloatingOpen] = useState(false);
  const [lockCount, setLockCount] = useState(0);

  const locksRef = useRef<Set<string>>(new Set());
  const pointerInsideRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const hasDomFocusOrOpenTrigger = useCallback((): boolean => {
    const zone = zoneRef?.current;
    if (!zone) return false;
    const active = document.activeElement;
    if (
      active &&
      zone.contains(active) &&
      (active.tagName === "INPUT" || active.tagName === "TEXTAREA")
    ) {
      return true;
    }
    if (zone.querySelector('[data-state="open"]')) {
      return true;
    }
    return false;
  }, [zoneRef]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    if (pinnedRef.current) return;
    if (locksRef.current.size > 0 || hasDomFocusOrOpenTrigger()) return;
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (pinnedRef.current || pointerInsideRef.current) return;
      if (locksRef.current.size > 0 || hasDomFocusOrOpenTrigger()) return;
      setFloatingOpen(false);
    }, FLOATING_SIDEBAR_CLOSE_DELAY_MS);
  }, [clearCloseTimer, hasDomFocusOrOpenTrigger]);

  const pin = useCallback(() => {
    clearCloseTimer();
    setPinned(true);
    setFloatingOpen(false);
  }, [clearCloseTimer, setPinned]);

  const unpin = useCallback(
    (options?: { keepOpen?: boolean }) => {
      clearCloseTimer();
      setPinned(false);
      setFloatingOpen(Boolean(options?.keepOpen));
    },
    [clearCloseTimer, setPinned],
  );

  const togglePinned = useCallback(
    (options?: { keepOpenOnUnpin?: boolean }) => {
      if (pinnedRef.current) {
        unpin({ keepOpen: options?.keepOpenOnUnpin ?? pointerInsideRef.current });
      } else {
        pin();
      }
    },
    [pin, unpin],
  );

  const openFloating = useCallback(() => {
    if (pinnedRef.current) return;
    clearCloseTimer();
    setFloatingOpen(true);
  }, [clearCloseTimer]);

  const closeFloating = useCallback(
    (force = false) => {
      clearCloseTimer();
      if (!force && (locksRef.current.size > 0 || hasDomFocusOrOpenTrigger())) return;
      setFloatingOpen(false);
    },
    [clearCloseTimer, hasDomFocusOrOpenTrigger],
  );

  const handleZoneMouseEnter = useCallback(() => {
    pointerInsideRef.current = true;
    clearCloseTimer();
    if (!pinnedRef.current) {
      setFloatingOpen(true);
    }
  }, [clearCloseTimer]);

  const handleZoneMouseLeave = useCallback(() => {
    pointerInsideRef.current = false;
    if (!pinnedRef.current) {
      scheduleClose();
    }
  }, [scheduleClose]);

  const setLock = useCallback(
    (key: string, locked: boolean) => {
      const locks = locksRef.current;
      const had = locks.has(key);
      if (locked && !had) {
        locks.add(key);
        setLockCount(locks.size);
        clearCloseTimer();
      } else if (!locked && had) {
        locks.delete(key);
        setLockCount(locks.size);
        if (locks.size === 0 && !pinnedRef.current && !pointerInsideRef.current) {
          scheduleClose();
        }
      }
    },
    [clearCloseTimer, scheduleClose],
  );

  // Global shortcut: Cmd+\ (macOS) or Ctrl+\ (Windows/Linux) toggles Docked <-> Floating.
  useEffect(() => {
    return registerGlobalShortcut({
      id: "app-shell.toggle-sidebar-pin",
      priority: 40,
      handler: (event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          !event.altKey &&
          !event.shiftKey &&
          (event.key === "\\" || event.code === "Backslash")
        ) {
          event.preventDefault();
          togglePinned({ keepOpenOnUnpin: false });
          return true;
        }
      },
    });
  }, [togglePinned]);

  // Clear floating state when returning to pinned mode.
  useEffect(() => {
    if (pinned) {
      clearCloseTimer();
      setFloatingOpen(false);
    }
  }, [clearCloseTimer, pinned]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  const value = useMemo<FloatingSidebarContextValue>(
    () => ({
      pinned,
      floatingOpen: !pinned && floatingOpen,
      paneVisible: pinned || floatingOpen,
      pin,
      unpin,
      togglePinned,
      openFloating,
      closeFloating,
      handleZoneMouseEnter,
      handleZoneMouseLeave,
      setLock,
      hasActiveLock: lockCount > 0,
    }),
    [
      pinned,
      floatingOpen,
      pin,
      unpin,
      togglePinned,
      openFloating,
      closeFloating,
      handleZoneMouseEnter,
      handleZoneMouseLeave,
      setLock,
      lockCount,
    ],
  );

  return (
    <FloatingSidebarContext.Provider value={value}>
      {children}
    </FloatingSidebarContext.Provider>
  );
}

export function useFloatingSidebar(): FloatingSidebarContextValue {
  return useContext(FloatingSidebarContext);
}

/** Declaratively lock the floating sidebar open while `active` is true. */
export function useFloatingSidebarLock(key: string, active: boolean): void {
  const { setLock } = useFloatingSidebar();
  useEffect(() => {
    setLock(key, active);
    return () => setLock(key, false);
  }, [key, active, setLock]);
}
