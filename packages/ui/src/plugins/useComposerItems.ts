import React from 'react';

import { getPiSessionStore } from '@/apps/pi-session-store';
import type { IconName } from '@/components/icon/icons';
import { toast } from '@/components/ui';
import { onWindowReturn } from '@/lib/onWindowReturn';
import { piClient } from '@/lib/pi/client';
import type { PiComposerControl } from '@/lib/pi/protocol';
import { getTabClientId } from '@/lib/pi/tab-client-id';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { usePiSessionSnapshot } from '@/sync/pi-session-context';
import { listComposerToggles } from './composerToggles';
import { pickDraftControl } from './draftRuntime';
import { controlHasValue, type ControlValue } from './extensionControls';
import { resolveExtensionControlIcon, resolvePluginIcon } from './icons';
import { rememberControls } from './rememberedControls';
import { selectComposerOverrides, selectComposerOverridesKnown, usePluginSessionStore, type ComposerTarget } from './sessionStore';
import { useDraftComposerControls } from './useDraftRuntime';
import { usePlugins } from './usePlugins';

/** One composer control, whoever declares it: a plugin's switch, or a Pi extension's control. */
export interface ComposerItem {
  key: string;
  control: PiComposerControl;
  /** The value to draw: the clicked one while it lands, else the owner's. */
  shown: ControlValue;
  /** A click is on its way, or the value isn't known yet. */
  busy: boolean;
  /** The owning session is hibernated after being idle; clicking wakes it. */
  hibernated?: boolean;
  icon: IconName | null;
  /** What Settings give every session without its own value. Plugin switches only. */
  defaultOn?: boolean;
  /** Asks for a value, a menu's item, or just to run. */
  choose: (value: ControlValue) => void;
}

/** The switches enabled plugins declare, as this session (or draft) has them. A click changes only that one. */
export function usePluginItems(directory: string | null | undefined, target: ComposerTarget): ComposerItem[] {
  const { plugins } = usePlugins(directory);
  const pending = usePluginSessionStore((state) => state.pending);
  const overrides = usePluginSessionStore(selectComposerOverrides(target));
  // Until a session's overrides are read (also after a failed read, which
  // focus retries), the switches show defaults and take no clicks.
  const known = usePluginSessionStore(selectComposerOverridesKnown(target));
  const sessionId = target.kind === 'session' ? target.sessionId : null;
  React.useEffect(() => {
    if (!sessionId) return;
    const load = () => void usePluginSessionStore.getState().load(sessionId);
    load();
    return onWindowReturn(load);
  }, [sessionId]);

  if (target.kind === 'none') return [];
  return listComposerToggles(plugins, overrides).map(({ plugin, toggle, on, defaultOn }) => {
    const { label, description, state } = toggle;
    return {
      key: `${plugin.id}:${toggle.id}`,
      control: { id: toggle.id, kind: 'toggle', label, description, value: on, command: '' },
      shown: on,
      defaultOn,
      busy: !known || (sessionId !== null && pending[`${sessionId}\n${plugin.id}\n${state}`] === true),
      icon: resolvePluginIcon(toggle.icon, on),
      choose: () => {
        const { set, setDraft } = usePluginSessionStore.getState();
        if (target.kind === 'draft') return setDraft(target.draftId, plugin.id, state, !on, defaultOn);
        void set(target.sessionId, plugin.id, state, !on, defaultOn).then((saved) => {
          if (!saved) toast.error(`Could not turn ${label} ${on ? 'off' : 'on'} for this session`);
        });
      },
    };
  });
}

const NO_CONTROLS: PiComposerControl[] = [];
/** How long a click's value is shown before the extension must have confirmed it. */
const PENDING_MS = 8000;

const extensionItem = (
  control: PiComposerControl,
  clicked: ControlValue,
  busy: boolean,
  choose: ComposerItem['choose'],
  hibernated = false,
): ComposerItem => {
  const shown = controlHasValue(control) ? clicked ?? control.value : undefined;
  return {
    key: `ext:${control.id}`,
    control,
    shown,
    busy,
    ...(hibernated ? { hibernated: true } : {}),
    icon: resolveExtensionControlIcon(control.icon, shown === true),
    choose,
  };
};

/** A click on its way. Its identity tells it from a later click on the same control. */
type Clicks = ReadonlyMap<string, { value: ControlValue }>;
const without = (id: string, click: { value: ControlValue }) => (clicks: Clicks): Clicks => (
  clicks.get(id) === click ? new Map([...clicks].filter(([other]) => other !== id)) : clicks
);

/** The open session's controls (`pichamber.control`). */
function useSessionItems(sessionId: string | null, directory: string | null | undefined): ComposerItem[] {
  const { controls, hibernated } = usePiSessionSnapshot(
    (state) => {
      const session = sessionId ? state.reducer.bySession.get(sessionId) : undefined;
      if (session?.extensionControls?.size) {
        return { controls: [...session.extensionControls.values()], hibernated: false };
      }
      if (session?.hibernated?.controls.size) {
        return { controls: [...session.hibernated.controls.values()], hibernated: true };
      }
      return { controls: NO_CONTROLS, hibernated: false };
    },
    (before, after) => (
      before.hibernated === after.hibernated
      && before.controls.length === after.controls.length
      && before.controls.every((control, index) => control === after.controls[index])
    ),
    sessionId ? `session:${sessionId}` : 'chrome',
    sessionId ?? '',
  );
  const [clicks, setClicks] = React.useState<Clicks>(new Map());
  const [wakingSessionId, setWakingSessionId] = React.useState<string | null>(null);
  const waking = Boolean(sessionId && wakingSessionId === sessionId);

  React.useEffect(() => {
    if (!hibernated && wakingSessionId === sessionId) setWakingSessionId(null);
  }, [hibernated, sessionId, wakingSessionId]);

  // Auto-wake a visible hibernated session with controls when returning to the window.
  React.useEffect(() => {
    if (!sessionId || !hibernated || controls.length === 0) return;
    return onWindowReturn(() => {
      void getPiSessionStore().reloadSession(sessionId).catch(() => {});
    });
  }, [controls.length, hibernated, sessionId]);

  // The extension's value caught up, or the control is gone: stop showing the click's.
  React.useEffect(() => {
    for (const [id, click] of clicks) {
      const control = controls.find((candidate) => candidate.id === id);
      if (!control || (controlHasValue(control) && control.value === click.value)) setClicks(without(id, click));
    }
  }, [clicks, controls]);

  // What this folder's extensions declare, for the next draft here to show while it starts.
  React.useEffect(() => {
    if (sessionId && !hibernated) rememberControls(getRuntimeKey(), directory, controls, { authoritative: false });
  }, [controls, directory, hibernated, sessionId]);

  return controls.map((control) => {
    const click = clicks.get(control.id);
    if (hibernated) {
      return extensionItem(control, undefined, waking, () => {
        if (!sessionId || waking) return;
        const targetSessionId = sessionId;
        setWakingSessionId(targetSessionId);
        void getPiSessionStore().reloadSession(targetSessionId).catch(() => {}).finally(() => {
          setWakingSessionId((current) => (current === targetSessionId ? null : current));
        });
      }, true);
    }
    return extensionItem(control, click?.value, Boolean(click), (value) => {
      if (!sessionId || (controlHasValue(control) && value === control.value)) return;
      const next = { value };
      setClicks((current) => new Map(current).set(control.id, next));
      setTimeout(() => setClicks(without(control.id, next)), PENDING_MS);
      void piClient.runExtensionControl(
        { sessionId, id: control.id, ...(value !== undefined ? { value } : {}), clientId: getTabClientId() },
        { ...(directory ? { directory } : {}), runtimeKey: getRuntimeKey() },
      ).then(({ ran }) => {
        // Nothing ran (the value was already set, or the control went away):
        // there is no event to wait for. An action is done once it answers.
        if (!ran || !controlHasValue(control)) setClicks(without(control.id, next));
      }, () => {
        setClicks(without(control.id, next));
        toast.error(`Could not ${controlHasValue(control) ? 'change' : 'run'} ${control.label}`);
      });
    });
  });
}

/**
 * A new-session draft's controls: its draft session's once that has started,
 * the folder's remembered ones before. A click before the draft session is
 * ready shows its value and waits; an action needs the draft session.
 */
function useDraftItems(draftId: string | null): ComposerItem[] {
  const { controls, status, picks } = useDraftComposerControls(draftId);
  return controls.map((control) => {
    const pick = picks[control.id];
    const mustWait = !controlHasValue(control) && status !== 'ready';
    return extensionItem(control, pick?.value, Boolean(pick?.sentAt) || mustWait, (value) => {
      if (draftId && !mustWait) pickDraftControl(draftId, control, value);
    });
  });
}

/** The controls Pi extensions declare: the open session's, or the draft's. */
export function useExtensionItems(directory: string | null | undefined, target: ComposerTarget): ComposerItem[] {
  const session = useSessionItems(target.kind === 'session' ? target.sessionId : null, directory);
  const draft = useDraftItems(target.kind === 'draft' ? target.draftId : null);
  return target.kind === 'draft' ? draft : session;
}
