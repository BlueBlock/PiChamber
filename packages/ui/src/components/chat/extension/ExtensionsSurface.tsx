import * as React from 'react';

import { getPiSessionStore } from '@/apps/pi-session-store';
import { AnsiText } from '@/components/chat/AnsiText';
import { useExtensionTextClass } from '@/components/chat/extension/custom/extensionPalette';
import { useSessionHibernated } from '@/components/extensions/panelState';
import { showingRailPanel, useRailPanels } from '@/components/extensions/railPanels';
import { runSessionCommand } from '@/components/extensions/runCommand';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { promoteRailPanel, type RailPanelEntry } from '@/lib/surfaces/panels';
import { cn } from '@/lib/utils';
import { draftRuntimeDirectory } from '@/plugins/draftRuntimeState';
import { useDraftExtensionPanels } from '@/plugins/useDraftRuntime';
import { useCommandCatalog } from '@/stores/useCommandCatalogStore';
import { invalidateLoadedExtensions, useLoadedExtensions } from '@/stores/useLoadedExtensionsStore';
import { normalizeContextPanelDirectoryKey, useUIStore } from '@/stores/useUIStore';
import { useInputStore } from '@/sync/input-store';
import { usePiSessionSnapshot } from '@/sync/pi-session-context';

const humanizeKey = (key: string): string => {
  const words = key.replace(/[-_]+/g, ' ').trim();
  if (!words) return key;
  return words.replace(/\b\w/g, (char) => char.toUpperCase());
};

export interface ExtensionsSurfaceProps {
  sessionId?: string | null;
  className?: string;
}

export const ExtensionsSurface: React.FC<ExtensionsSurfaceProps> = ({ sessionId, className }) => {
  const selectedSessionId = usePiSessionSnapshot((state) => state.selectedSessionId);
  const draftPanels = useDraftExtensionPanels(!sessionId && !selectedSessionId);
  const activeSessionId = sessionId ?? selectedSessionId ?? draftPanels.sessionId;
  const sessionHibernated = useSessionHibernated(activeSessionId);

  // Pi-native `ctx.ui.setWidget` content only. Statuses belong to the composer
  // strip; PiChamber-only panels/apps are intentionally not rendered here yet.
  // The reducer replaces the widget map copy-on-write, so reference equality
  // is exact and stays cheap while unrelated session state streams.
  const widgetMap = usePiSessionSnapshot(
    (state) => (activeSessionId ? state.reducer.bySession.get(activeSessionId)?.extensionWidgets : undefined),
    (a, b) => a === b,
    activeSessionId ? `session:${activeSessionId}` : 'chrome',
  );
  const widgets = React.useMemo(() => [...(widgetMap?.entries() ?? [])], [widgetMap]);
  const textClass = useExtensionTextClass(widgets.length > 0);

  const [collapsedWidgets, setCollapsedWidgets] = React.useState<Record<string, boolean>>({});
  const [commandQuery, setCommandQuery] = React.useState('');

  // Every panel of the session: those on the rail, and those hidden or over
  // the rail's limit, which can only be reached from here.
  const directory = useEffectiveDirectory();
  const directoryKey = directory ? normalizeContextPanelDirectoryKey(directory) : '';
  const panelState = useUIStore((state) => (directoryKey ? state.contextPanelByDirectory[directoryKey] : undefined));
  const railOrder = useUIStore((state) => state.contextRailOrder);
  const hidden = useUIStore((state) => state.contextRailHidden);
  const railPanels = useRailPanels(activeSessionId, railOrder, hidden, showingRailPanel(panelState));
  const { commands: catalogCommands } = useCommandCatalog(directory || undefined);
  const extensionCommands = React.useMemo(
    () => catalogCommands.filter((command) => command.source === 'extension'),
    [catalogCommands],
  );
  const normalizedCommandQuery = commandQuery.trim().toLowerCase();
  const filteredCommands = React.useMemo(
    () => (normalizedCommandQuery
      ? extensionCommands.filter((command) =>
        command.invocationName.toLowerCase().includes(normalizedCommandQuery)
        || (command.description?.toLowerCase().includes(normalizedCommandQuery) ?? false))
      : extensionCommands),
    [extensionCommands, normalizedCommandQuery],
  );
  const { extensions: loadedExtensions, error: loadedExtensionsError } = useLoadedExtensions(directory || undefined);

  // Native panels (Agents) are listed too, and so is every hidden panel this
  // session does not run: whatever was hidden comes back from here.
  const panels = React.useMemo(
    () => [...railPanels.rail, ...railPanels.overflow, ...railPanels.hiddenElsewhere],
    [railPanels],
  );
  const visibleExtensionIds = React.useMemo(
    () => railPanels.rail.filter((entry) => !entry.native).map((entry) => entry.railId),
    [railPanels.rail],
  );
  const setRailOrder = useUIStore((state) => state.setContextRailOrder);

  const toggleWidget = React.useCallback((key: string) => {
    setCollapsedWidgets((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleRunCommand = React.useCallback((invocationName: string) => {
    if (!activeSessionId) {
      useInputStore.getState().requestStarterInsert(`/${invocationName} `);
      return;
    }
    void runSessionCommand({
      sessionId: activeSessionId,
      directory: draftRuntimeDirectory(activeSessionId) ?? (directory || undefined),
      command: invocationName,
    }).then(({ ran }) => {
      if (!ran) toast.error(`Could not run /${invocationName}`);
    }, () => {
      toast.error(`Could not run /${invocationName}`);
    });
  }, [activeSessionId, directory]);

  const openExtensionSettings = React.useCallback(() => {
    const ui = useUIStore.getState();
    ui.setSettingsPage('plugins');
    ui.setSettingsDialogOpen(true);
  }, []);

  const hasLoadedSection = loadedExtensions.length > 0 || loadedExtensionsError;

  if (widgets.length === 0 && panels.length === 0 && extensionCommands.length === 0 && !hasLoadedSection) {
    return (
      <div
        className={cn('flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center', className)}
        data-testid="extensions-surface-empty"
      >
        <Icon name="plug-2" aria-hidden="true" className="size-6 text-subtle-foreground" />
        <p className="typography-ui-label font-medium text-foreground">Nothing from extensions yet</p>
        <p className="max-w-60 text-pretty typography-micro text-muted-foreground">
          Panels, commands, loaded extensions, and widgets show up here.
        </p>
      </div>
    );
  }

  return (
    <div
      className={cn('flex h-full min-h-0 flex-col overflow-y-auto', className)}
      data-testid="extensions-surface"
    >
      {panels.length > 0 ? (
        <SurfaceSection title="Panels" count={panels.length}>
          {panels.map((panel) => (
            <PanelRow
              key={panel.railId}
              panel={panel}
              hidden={hidden.includes(panel.railId)}
              onRail={railPanels.rail.some((entry) => entry.railId === panel.railId)}
              hibernated={sessionHibernated && !panel.native && !panel.absent}
              directoryKey={directoryKey}
              onWake={() => {
                if (activeSessionId && sessionHibernated) {
                  void getPiSessionStore().reloadSession(activeSessionId).catch(() => {});
                }
              }}
              onPromote={() => setRailOrder(promoteRailPanel(railOrder, visibleExtensionIds, panel.railId))}
            />
          ))}
        </SurfaceSection>
      ) : null}
      {extensionCommands.length > 0 ? (
        <SurfaceSection title="Commands" count={extensionCommands.length}>
          {extensionCommands.length > 5 ? (
            <div className="px-1.5 pb-1">
              <input
                type="search"
                value={commandQuery}
                onChange={(event) => setCommandQuery(event.target.value)}
                placeholder="Filter commands…"
                aria-label="Filter extension commands"
                className="h-7 w-full rounded-md border border-border/60 bg-background px-2 typography-micro text-foreground placeholder:text-subtle-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]"
              />
            </div>
          ) : null}
          {filteredCommands.length === 0 ? (
            <p className="px-2 py-1.5 typography-micro text-muted-foreground">No matching commands</p>
          ) : filteredCommands.map((command) => (
            <div
              key={command.id}
              data-testid={`extension-command-row-${command.invocationName}`}
              className="group flex min-w-0 items-center gap-1 rounded-md px-2 py-1 hover:bg-interactive-hover"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono typography-ui-label text-foreground">/{command.invocationName}</div>
                {command.description ? (
                  <div className="truncate typography-micro text-muted-foreground" title={command.description}>
                    {command.description}
                  </div>
                ) : null}
              </div>
              <Button
                variant="ghost"
                size="xs"
                disabled={!activeSessionId}
                aria-label={`Run /${command.invocationName}`}
                onClick={() => handleRunCommand(command.invocationName)}
              >
                Run
              </Button>
              <Button
                variant="ghost"
                size="xs"
                aria-label={`Insert /${command.invocationName}`}
                onClick={() => useInputStore.getState().requestStarterInsert(`/${command.invocationName} `)}
              >
                Insert
              </Button>
            </div>
          ))}
        </SurfaceSection>
      ) : null}
      {hasLoadedSection ? (
        <SurfaceSection
          title="Loaded in this session"
          count={loadedExtensions.length}
          trailing={
            <Button variant="ghost" size="xs" onClick={openExtensionSettings} className="h-5 px-1.5 typography-micro text-muted-foreground hover:text-foreground">
              <Icon name="settings-3" aria-hidden="true" className="size-3" />
              Manage
            </Button>
          }
        >
          {loadedExtensionsError && loadedExtensions.length === 0 ? (
            <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5">
              <span className="typography-micro text-muted-foreground">Could not load extension list</span>
              <Button variant="ghost" size="xs" onClick={() => invalidateLoadedExtensions(directory)}>
                <Icon name="refresh" aria-hidden="true" className="size-3" />
                Retry
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-1 px-1.5 py-1" data-testid="loaded-extensions-list">
              {loadedExtensions.map((extension) => (
                <span
                  key={extension.id}
                  className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 typography-micro text-foreground"
                >
                  <Icon name="plug-2" aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                  <span className="truncate">{extension.name}</span>
                </span>
              ))}
            </div>
          )}
        </SurfaceSection>
      ) : null}
      {widgets.length > 0 ? (
      <SurfaceSection title="Widgets" count={widgets.length}>
        {widgets.map(([key, widget]) => (
          <CollapsibleRow
            key={key}
            title={humanizeKey(key)}
            meta={widget.placement === 'belowEditor' ? 'below editor' : 'above editor'}
            collapsed={Boolean(collapsedWidgets[key])}
            onToggle={() => toggleWidget(key)}
            testId={`extension-widget-${key}`}
          >
            <div className={cn('max-h-64 overflow-auto rounded-md bg-muted/40 px-2 py-1.5 font-mono typography-micro leading-relaxed text-foreground', textClass)}>
              {widget.lines.map((line, index) => (
                <span key={index} className="block whitespace-pre-wrap">
                  <AnsiText text={line} />
                </span>
              ))}
            </div>
          </CollapsibleRow>
        ))}
      </SurfaceSection>
      ) : null}
    </div>
  );
};

/**
 * A panel: opens it; its trailing button hides it from the rail or brings it
 * back. A panel the session does not run has no Hide: on the rail it is only
 * an open tab, so its button closes that tab; hidden, it can still be shown.
 */
const PanelRow: React.FC<{
  panel: RailPanelEntry;
  hidden: boolean;
  onRail: boolean;
  hibernated: boolean;
  directoryKey: string;
  onWake: () => void;
  onPromote: () => void;
}> = ({
  panel,
  hidden,
  onRail,
  hibernated,
  directoryKey,
  onWake,
  onPromote,
}) => {
  const openPanel = useUIStore((state) => state.openContextRailPanel);
  const closePanel = useUIStore((state) => state.closeContextRailPanel);
  const setHidden = useUIStore((state) => state.setContextRailPanelHidden);
  // Hidden and not running here: there is nothing to open.
  const canOpen = Boolean(directoryKey) && !(panel.absent && !onRail);
  const isOverflow = !hidden && !panel.absent && !onRail;
  const status = hidden ? 'Hidden' : panel.absent ? 'Not running' : hibernated ? 'Paused (idle)' : onRail ? '' : 'Rail is full';
  const content = (
    <>
      <Icon name={panel.icon} aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground', hibernated && 'opacity-60')} />
      <span className={cn('min-w-0 shrink-0 truncate typography-ui-label text-foreground', hibernated && 'text-muted-foreground')}>{panel.label}</span>
      {panel.badge ? <span className="min-w-0 truncate typography-micro text-muted-foreground">{panel.badge}</span> : null}
      {!hibernated && panel.attention ? (
        <span
          aria-label={panel.attention === 'error' ? 'Needs attention' : 'Warning'}
          className={cn('size-1.5 shrink-0 rounded-full', panel.attention === 'error' ? 'bg-[var(--status-error)]' : 'bg-[var(--status-warning)]')}
        />
      ) : null}
      <span className="ml-auto shrink-0 whitespace-nowrap typography-micro text-muted-foreground">{status}</span>
    </>
  );
  const rowClass = 'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left';
  return (
    <div className="group flex min-w-0 items-center gap-1 rounded-md hover:bg-interactive-hover" data-testid={`extension-panel-row-${panel.railId}`}>
      {canOpen ? (
        <button
          type="button"
          onClick={() => {
            if (hibernated) onWake();
            openPanel(directoryKey, panel.railId, panel.label, { toggle: false });
          }}
          className={cn(rowClass, 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]')}
        >
          {content}
        </button>
      ) : (
        <div className={rowClass} title={panel.description}>{content}</div>
      )}
      <button
        type="button"
        onClick={() => {
          if (hidden) setHidden(panel.railId, false);
          else if (panel.absent) closePanel(directoryKey, panel.railId);
          else if (isOverflow) onPromote();
          else setHidden(panel.railId, true);
        }}
        className="shrink-0 rounded-md px-2 py-1 typography-micro text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]"
      >
        {hidden ? 'Show on rail' : panel.absent ? 'Close' : isOverflow ? 'Move to rail' : 'Hide from rail'}
      </button>
    </div>
  );
};

/** Flat labelled section, matching the GitHub list sections in the rail. */
const SurfaceSection: React.FC<{
  title: string;
  count: number;
  trailing?: React.ReactNode;
  children: React.ReactNode;
}> = ({
  title,
  count,
  trailing,
  children,
}) => (
  <section aria-label={title} className="border-t border-border/60 first:border-t-0">
    <div className="flex items-center gap-1.5 px-3 pb-0.5 pt-1.5">
      <p className="flex items-center gap-1.5 typography-micro font-medium text-muted-foreground">
        {title}
        <span className="tabular-nums text-subtle-foreground">{count}</span>
      </p>
      {trailing ? <div className="ml-auto">{trailing}</div> : null}
    </div>
    <div className="flex flex-col p-1 pt-0.5">{children}</div>
  </section>
);

/** Rail row with a chevron glyph column; the body indents under the title. */
const CollapsibleRow: React.FC<{
  title: string;
  meta?: string;
  collapsed: boolean;
  onToggle: () => void;
  testId: string;
  children: React.ReactNode;
}> = ({ title, meta, collapsed, onToggle, testId, children }) => (
  <div data-testid={testId}>
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-interactive-hover"
    >
      <span className="inline-flex w-4 shrink-0 items-center justify-center">
        <Icon
          name={collapsed ? 'arrow-right-s' : 'arrow-down-s'}
          aria-hidden="true"
          className="size-3.5 text-muted-foreground"
        />
      </span>
      <span className="min-w-0 flex-1 truncate typography-ui-label text-foreground" title={title}>
        {title}
      </span>
      {meta ? (
        <span className="shrink-0 whitespace-nowrap typography-micro text-muted-foreground">{meta}</span>
      ) : null}
    </button>
    {!collapsed && <div className="pb-2 pl-8 pr-2 pt-0.5">{children}</div>}
  </div>
);
