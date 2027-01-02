import { create } from 'zustand';

import type { ExtensionPanel } from '@/lib/pi/extension-blocks';
import type { PiComposerControl, PiExtensionDialogPayload } from '@/lib/pi/protocol';
import type { PiExtensionEditorOp } from '@/lib/pi/reducers/reducerTypes';
import type { PiModelRef, PiThinkingLevel } from '@/lib/pi/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { ControlValue } from './extensionControls';

export type DraftRuntimeStatus = 'starting' | 'ready' | 'failed' | 'expired';

export const NO_DRAFT_PANELS: ReadonlyMap<string, ExtensionPanel> = new Map();
export const NO_DRAFT_EDITOR_OPS: readonly PiExtensionEditorOp[] = [];

interface DraftRuntimeEntry {
  draftId: string;
  runtimeKey: string;
  directory: string;
  status: DraftRuntimeStatus;
  sessionId: string | null;
  /** The runtime's controls once it reported them; kept after it expires. */
  controls: PiComposerControl[] | null;
  /** Blocking extension dialogs waiting for an answer on this draft session. */
  dialogs: PiExtensionDialogPayload[];
  /** Live extension panels declared on this draft session (never persisted). */
  panels: ReadonlyMap<string, ExtensionPanel>;
  /** Pending editor text writes (`ctx.ui.setEditorText` / paste) for the draft composer. */
  editorOps: readonly PiExtensionEditorOp[];
  model: PiModelRef | null;
  thinking: PiThinkingLevel | null;
  /** When the start failed; a new attempt waits `DRAFT_FAILURE_BACKOFF_MS`. */
  failedAt?: number;
  /** The server has no draft sessions: never try again on this runtime. */
  unsupported?: boolean;
  /**
   * The runtime's model was set by an extension and is not one the composer
   * lists: the composer's model and thinking are not pushed to it, and the
   * adopting create sends the draft's own (`ConsumedDraftRuntime`).
   */
  modelUnlisted?: boolean;
  /**
   * A model turn started in this draft's session, which made it an ordinary
   * session (`releasePromoted`). This draft gets no other draft session:
   * whatever started the turn would start one in each.
   */
  turnStarted?: boolean;
}

/**
 * A click made in the draft. It waits for the draft session, is sent there,
 * and is settled once the extension reports the value. A settled value is not
 * drawn but kept as long as the draft: a draft session started again, or a
 * session created without one, gets it too.
 */
export interface DraftPick {
  value: ControlValue;
  /** Sent to the draft session, which has not reported the value yet. */
  sentAt?: number;
  /** Normalized slash command name (`/<name>`) sent for this click. */
  command?: string;
  settled?: true;
  /** Runs a command and has no value: nothing to keep once it ran. */
  once?: true;
}

export type DraftPicks = Record<string, DraftPick>;

interface DraftRuntimeState {
  entry: DraftRuntimeEntry | null;
  /** One draft's clicks, by control id. */
  picks: { draftId: string; values: DraftPicks } | null;
}

export const useDraftRuntimeStore = create<DraftRuntimeState>(() => ({ entry: null, picks: null }));

export const getEntry = () => useDraftRuntimeStore.getState().entry;
export const setEntry = (entry: DraftRuntimeEntry | null) => useDraftRuntimeStore.setState({ entry });
export const patchEntry = (patch: Partial<DraftRuntimeEntry>) => {
  const entry = getEntry();
  if (entry) setEntry({ ...entry, ...patch });
};

/** The draft session's folder when `sessionId` matches the active draft runtime. */
export const draftRuntimeDirectory = (sessionId: string | null | undefined): string | undefined => {
  if (!sessionId) return undefined;
  const entry = getEntry();
  if (!entry || entry.sessionId !== sessionId || entry.runtimeKey !== getRuntimeKey()) return undefined;
  return entry.directory && entry.directory !== 'global' ? entry.directory : undefined;
};

/** Alias retained for existing dialog callers. */
export const draftDialogDirectory = draftRuntimeDirectory;

/** Drop draft editor ops already applied to the composer up through `sequence`. */
export const consumeDraftEditorOps = (sessionId: string, sequence: number): void => {
  const entry = getEntry();
  if (!entry || entry.sessionId !== sessionId || entry.editorOps.length === 0) return;
  const remaining = entry.editorOps.filter((op) => op.sequence > sequence);
  if (remaining.length === entry.editorOps.length) return;
  patchEntry({ editorOps: remaining.length > 0 ? remaining : NO_DRAFT_EDITOR_OPS });
};

/** Restarts a draft session the daemon no longer has. */
export type OnDraftGone = (sessionId: string) => void;

/** The draft session is gone on the daemon (a request named it unknown). */
export const isSessionGone = (error: unknown) => (error as { code?: unknown } | null)?.code === 'INVALID_SESSION';
