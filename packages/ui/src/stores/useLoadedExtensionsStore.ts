import React from 'react';
import { create } from 'zustand';

import { piClient } from '@/lib/pi/client';
import type { PiLoadedExtension } from '@/lib/pi/protocol';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { createDirectoryListCache, directoryListKey } from './utils/directoryListCache';

const NO_EXTENSIONS: PiLoadedExtension[] = [];

const cache = createDirectoryListCache<PiLoadedExtension>(30_000);

interface LoadedExtensionsState {
  lists: Record<string, PiLoadedExtension[]>;
  failed: Record<string, boolean>;
  revision: number;
}

/** Pi extensions currently loaded per server and folder. */
const useLoadedExtensionsStore = create<LoadedExtensionsState>()(() => ({
  lists: {},
  failed: {},
  revision: 0,
}));

/** Reload loaded extensions for one folder, or all folders on the active runtime. */
export const invalidateLoadedExtensions = (directory?: string | null): void => {
  cache.invalidate(directory);
  useLoadedExtensionsStore.setState((state) => ({ revision: state.revision + 1 }));
};

export const resetLoadedExtensionsForRuntimeSwitch = (): void => {
  cache.clear();
  useLoadedExtensionsStore.setState({ lists: {}, failed: {}, revision: 0 });
};

/** Non-React count of cached loaded extensions for the folder (rail shortcut parity). */
export const getLoadedExtensionsCount = (directory?: string | null): number => {
  const folder = directory?.trim();
  if (!folder) return 0;
  const key = directoryListKey(getRuntimeKey(), folder);
  return useLoadedExtensionsStore.getState().lists[key]?.length ?? 0;
};

/**
 * Extensions loaded by Pi for `directory`. A failed fetch preserves any prior
 * list for that folder and flags `error: true` instead of treating failure as
 * an authoritative empty list.
 */
export function useLoadedExtensions(directory?: string): {
  extensions: PiLoadedExtension[];
  isLoading: boolean;
  error: boolean;
} {
  const runtimeKey = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey);
  const folder = directory?.trim();
  const key = directoryListKey(runtimeKey, folder);
  const list = useLoadedExtensionsStore((state) => state.lists[key]);
  const failed = useLoadedExtensionsStore((state) => Boolean(state.failed[key]));
  const revision = useLoadedExtensionsStore((state) => state.revision);

  React.useEffect(() => {
    if (!folder) return;
    let cancelled = false;
    void cache.load(
      key,
      async () => (await piClient.listExtensions(folder, { runtimeKey })).extensions,
      (extensions) => {
        if (cancelled) return;
        if (extensions !== undefined) {
          useLoadedExtensionsStore.setState((state) => ({
            lists: { ...state.lists, [key]: extensions },
            failed: state.failed[key] ? { ...state.failed, [key]: false } : state.failed,
          }));
          return;
        }
        const cached = cache.get(key);
        if (cached !== undefined) {
          useLoadedExtensionsStore.setState((state) => (
            state.lists[key] === cached && !state.failed[key]
              ? state
              : { lists: { ...state.lists, [key]: cached }, failed: { ...state.failed, [key]: false } }
          ));
        }
      },
    ).then((ok) => {
      if (cancelled || ok) return;
      useLoadedExtensionsStore.setState((state) => (
        state.failed[key] ? state : { failed: { ...state.failed, [key]: true } }
      ));
    });
    return () => {
      cancelled = true;
    };
  }, [folder, key, revision, runtimeKey]);

  return {
    extensions: list ?? NO_EXTENSIONS,
    isLoading: Boolean(folder) && list === undefined && !failed,
    error: failed,
  };
}
