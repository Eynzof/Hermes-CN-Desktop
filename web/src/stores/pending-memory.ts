import { atom } from "jotai";

export interface PendingMemoryDialogState {
  open: boolean;
  /** Optional profile override when opened from a chat belonging to another profile. */
  profile: string | null;
}

export const pendingMemoryDialogAtom = atom<PendingMemoryDialogState>({
  open: false,
  profile: null,
});

export const openPendingMemoryDialogAtom = atom(
  null,
  (_get, set, profile?: string | null) => {
    set(pendingMemoryDialogAtom, {
      open: true,
      profile: profile?.trim() || null,
    });
  },
);

export const closePendingMemoryDialogAtom = atom(null, (_get, set) => {
  set(pendingMemoryDialogAtom, (prev) =>
    prev.open ? { open: false, profile: null } : prev,
  );
});
