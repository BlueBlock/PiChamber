import { create } from 'zustand';

import { getPiSessionStore } from '@/apps/pi-session-store';
import type { ExtensionPanel } from '@/lib/pi/extension-blocks';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { NO_DRAFT_PANELS, useDraftRuntimeStore } from '@/plugins/draftRuntimeState';
import { usePiSessionSnapshot } from '@/sync/pi-session-context';

const NO_PANELS: ReadonlyMap<string, ExtensionPanel> = NO_DRAFT_PANELS;

const matchingDraftEntry = (sessionId: string | null | undefined) => {
  if (!sessionId) return null;
  const entry = useDraftRuntimeStore.getState().entry;
  if (!entry || entry.sessionId !== sessionId || entry.runtimeKey !== getRuntimeKey()) return null;
  return entry;
};

/**
 * The session's live extension panels (or the active draft runtime's panels
 * when `sessionId` names the live draft session). The reducer replaces the map
 * copy-on-write, so reference equality is exact and streaming text does not
 * re-render panel readers.
 */
export const useSessionExtensionPanels = (sessionId: string | null | undefined): ReadonlyMap<string, ExtensionPanel> => {
  const reducerPanels = usePiSessionSnapshot(
    (state) => {
      const session = sessionId ? state.reducer.bySession.get(sessionId) : undefined;
      if (!session) return undefined;
      if (session.extensionPanels?.size) return session.extensionPanels;
      return session.hibernated?.panels ?? session.extensionPanels;
    },
    (a, b) => a === b,
    sessionId ? `session:${sessionId}` : 'chrome',
  );
  const draftPanels = useDraftRuntimeStore((state) => {
    const entry = state.entry;
    if (!sessionId || !entry || entry.status !== 'ready' || entry.sessionId !== sessionId || entry.runtimeKey !== getRuntimeKey()) {
      return undefined;
    }
    return entry.panels;
  });
  return reducerPanels ?? draftPanels ?? NO_PANELS;
};

/** True while this session was unloaded by the daemon after being idle. */
export const useSessionHibernated = (sessionId: string | null | undefined): boolean => usePiSessionSnapshot(
  (state) => Boolean(sessionId && state.reducer.bySession.get(sessionId)?.hibernated),
  (a, b) => a === b,
  sessionId ? `session:${sessionId}` : 'chrome',
);

/** Non-React lookup of one live panel from the session reducer or active draft runtime. */
export const getLiveExtensionPanel = (
  sessionId: string | null | undefined,
  panelId: string | null | undefined,
): ExtensionPanel | null => {
  if (!sessionId || !panelId) return null;
  const session = getPiSessionStore().getState().reducer.bySession.get(sessionId);
  const reducerPanel = session?.extensionPanels?.get(panelId) ?? session?.hibernated?.panels.get(panelId);
  if (reducerPanel) return reducerPanel;
  const draft = matchingDraftEntry(sessionId);
  return draft?.status === 'ready' ? draft.panels.get(panelId) ?? null : null;
};

/**
 * Whether this client has the session (or active draft runtime) loaded at all.
 * Before then its panels are unknown, not absent, so nothing should say a
 * panel is not running.
 */
export const useSessionLoaded = (sessionId: string | null | undefined): boolean => {
  const inReducer = usePiSessionSnapshot(
    (state) => (sessionId ? state.reducer.bySession.has(sessionId) : false),
    (a, b) => a === b,
    sessionId ? `session:${sessionId}` : 'chrome',
  );
  const inDraft = useDraftRuntimeStore((state) => {
    const entry = state.entry;
    return Boolean(sessionId && entry && entry.status === 'ready' && entry.sessionId === sessionId && entry.runtimeKey === getRuntimeKey());
  });
  return inReducer || inDraft;
};

/** One live panel, or null when the session has none by that id. */
export const useExtensionPanel = (sessionId: string | null | undefined, panelId: string | null | undefined): ExtensionPanel | null => {
  const panels = useSessionExtensionPanels(sessionId);
  return panelId ? panels.get(panelId) ?? null : null;
};

const selectionKey = (sessionId: string, railId: string) => `${sessionId}\u0000${railId}`;

interface PanelSelectionState {
  /** The row each panel shows on its own; absent lists the panel. Not persisted. */
  selected: Record<string, string>;
  select: (sessionId: string, railId: string, itemId: string | null) => void;
}

export const usePanelSelection = create<PanelSelectionState>((set) => ({
  selected: {},
  select: (sessionId, railId, itemId) => set((state) => {
    const key = selectionKey(sessionId, railId);
    if ((state.selected[key] ?? null) === itemId) return state;
    const selected = { ...state.selected };
    if (itemId) selected[key] = itemId;
    else delete selected[key];
    return { selected };
  }),
}));

export const useSelectedPanelItem = (sessionId: string | null | undefined, railId: string): string | null => (
  usePanelSelection((state) => (sessionId ? state.selected[selectionKey(sessionId, railId)] ?? null : null))
);
