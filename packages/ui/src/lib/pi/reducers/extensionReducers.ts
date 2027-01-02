import type { PiEventPayloads } from '../protocol';
import type { PiExtensionEditorOp, PiReducerSessionState, PiReducerState } from './reducerTypes';
import { nextExtensionFeedId, withSession } from './reducerHelpers';
import type { PiSessionId } from '../types';
import { parseExtensionPanel, type ExtensionPanel } from '../extension-blocks';

/** What an extension reported most recently; notices are chat rows, so more of them stay. */
const MAX_ERRORS = 10;
const MAX_NOTICES = 50;
const MAX_EDITOR_OPS = 32;

/** A changed copy of a map: `undefined` removes the entry. */
const withEntry = <T>(map: Map<string, T> | undefined, key: string, value: T | undefined): Map<string, T> => {
  const next = new Map(map);
  if (value === undefined) next.delete(key);
  else next.set(key, value);
  return next;
};

export const reduceExtensionStatus = (
  session: PiReducerSessionState,
  { key, text }: PiEventPayloads['extension.status'],
): void => {
  session.extensionStatuses = withEntry(session.extensionStatuses, key, text || undefined);
};

export const reduceExtensionControl = (
  session: PiReducerSessionState,
  { control, id }: PiEventPayloads['extension.control'],
): void => {
  session.extensionControls = withEntry(session.extensionControls, control?.id ?? id!, control);
};

/**
 * Pure panel update shared by normal sessions and draft runtimes. Returns the
 * updated map, or null when the event is malformed or misses its base HTML.
 */
export const applyExtensionPanelEvent = (
  current: ReadonlyMap<string, ExtensionPanel> | undefined,
  payload: PiEventPayloads['extension.panel'],
): Map<string, ExtensionPanel> | null => {
  if (payload.removed) {
    return withEntry(current ? new Map(current) : undefined, payload.id, undefined);
  }
  const parsed = parseExtensionPanel(payload.panel);
  if (!parsed) return null;
  const previous = current?.get(parsed.id);
  let panel = parsed;
  if (payload.keepBody && previous) {
    // A header-only event parses with no page or data of its own.
    panel = { ...parsed, blocks: previous.blocks, html: previous.html, data: previous.data };
  } else if (payload.keepHtml) {
    // Without the page (this client missed it), there is nothing to draw
    // the data with: wait for the next snapshot.
    if (previous?.html === undefined) return null;
    panel = { ...parsed, blocks: [], html: previous.html };
  }
  return withEntry(current ? new Map(current) : undefined, panel.id, panel);
};

/**
 * Apply one `extension.panel` event: the whole panel, its header with
 * `keepBody` (the body this client has stays, same reference, so readers of
 * the body do not re-render), new `data` with `keepHtml` (the page stays),
 * or its removal.
 */
export const reduceExtensionPanel = (
  session: PiReducerSessionState,
  payload: PiEventPayloads['extension.panel'],
): void => {
  const next = applyExtensionPanelEvent(session.extensionPanels, payload);
  if (next) session.extensionPanels = next;
};

export const extensionPanelsFromSnapshot = (list: readonly unknown[]): Map<string, ExtensionPanel> => new Map(
  list.flatMap((raw) => {
    const panel = parseExtensionPanel(raw);
    return panel ? [[panel.id, panel]] : [];
  }),
);

export const widgetOf = (
  { lines, placement }: { lines: string[]; placement?: 'aboveEditor' | 'belowEditor' },
) => ({ lines, placement: placement ?? 'aboveEditor' });

export const reduceExtensionWidget = (
  session: PiReducerSessionState,
  { key, lines, placement }: PiEventPayloads['extension.widget'],
): void => {
  session.extensionWidgets = withEntry(
    session.extensionWidgets,
    key,
    lines?.length ? widgetOf({ lines, placement }) : undefined,
  );
};

export const reduceExtensionDialog = (
  session: PiReducerSessionState,
  payload: PiEventPayloads['extension.dialog'],
): void => {
  if (session.extensionDialogs.some((dialog) => dialog.requestId === payload.requestId)) return;
  session.extensionDialogs = [...session.extensionDialogs, payload];
};

export const reduceExtensionDialogDismiss = (session: PiReducerSessionState, requestId: string): void => {
  if (!session.extensionDialogs.some((dialog) => dialog.requestId === requestId)) return;
  session.extensionDialogs = session.extensionDialogs.filter((dialog) => dialog.requestId !== requestId);
};

export const reduceExtensionNotify = (
  session: PiReducerSessionState,
  { id, message, level, createdAt }: PiEventPayloads['extension.notify'],
): void => {
  // Older servers send no id and no time.
  const notice = { id: id || nextExtensionFeedId(), message, level, createdAt: createdAt ?? Date.now() };
  session.extensionNotices = [...session.extensionNotices, notice].slice(-MAX_NOTICES);
};

export const appendExtensionEditorOp = (
  current: readonly PiExtensionEditorOp[] | undefined,
  { text, mode = 'set' }: PiEventPayloads['extension.editor'],
  sequence: number,
): PiExtensionEditorOp[] => {
  const earlier = mode === 'set' ? [] : current ?? [];
  return [...earlier, { text, mode, sequence }].slice(-MAX_EDITOR_OPS);
};

export const reduceExtensionEditor = (
  session: PiReducerSessionState,
  payload: PiEventPayloads['extension.editor'],
  sequence: number,
): void => {
  session.extensionEditorOps = appendExtensionEditorOp(session.extensionEditorOps, payload, sequence);
};

export const reduceExtensionError = (
  session: PiReducerSessionState,
  payload: PiEventPayloads['extension.error'],
): void => {
  const error = { ...payload, id: nextExtensionFeedId(), createdAt: Date.now() };
  session.extensionErrors = [...session.extensionErrors, error].slice(-MAX_ERRORS);
};

/** Both fields absent: the extension is done. */
export const reduceExtensionWorking = (
  session: PiReducerSessionState,
  { message, visible }: PiEventPayloads['extension.working'],
): void => {
  session.extensionWorking = message || visible !== undefined ? { message: message || undefined, visible } : undefined;
};

/** Drop a dialog this client answered. Returns the same state when it is already gone. */
export const dismissExtensionDialog = (
  state: PiReducerState,
  sessionId: PiSessionId,
  requestId: string,
): PiReducerState => {
  const session = state.bySession.get(sessionId);
  if (!session) return state;
  const next = { ...session };
  reduceExtensionDialogDismiss(next, requestId);
  return next.extensionDialogs === session.extensionDialogs ? state : withSession(state, next);
};
