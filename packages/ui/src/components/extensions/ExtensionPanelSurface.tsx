import * as React from 'react';

import { getPiSessionStore } from '@/apps/pi-session-store';
import { Button } from '@/components/ui/button';
import { findExtensionItem, type ExtensionItem } from '@/lib/pi/extension-blocks';
import { extensionRailId } from '@/lib/surfaces/panels';
import { cn } from '@/lib/utils';
import { ExtensionBlocks } from './ExtensionBlocks';
import { ItemDetailHeader } from './ExtensionItems';
import { PanelBackBar } from './PanelBackBar';
import { ExtensionFrame } from './ExtensionFrame';
import { useExtensionPanelOpener } from './panelOpenerContext';
import {
    usePanelSelection,
    useSelectedPanelItem,
    useSessionExtensionPanels,
    useSessionHibernated,
    useSessionLoaded,
} from './panelState';

interface ExtensionPanelSurfaceProps {
    sessionId: string | null | undefined;
    panelId: string;
    /** Closes the tab or sheet; offered when the panel is not running. */
    onClose?: () => void;
    /**
     * Draw the panel's badge above the list. The phone sheet's title is the
     * panel title alone; a desktop tab draws the badge in its header instead.
     */
    showBadge?: boolean;
    className?: string;
}

/**
 * A row on its own, under the panel's back bar: its header, description and
 * current step, then its detail blocks. The button says Back: the tab header
 * or sheet title already names the panel.
 */
const ItemDetail: React.FC<{
    item: ExtensionItem;
    sessionId: string | null | undefined;
    messageId: string;
    onBack: () => void;
    className?: string;
}> = ({ item, sessionId, messageId, onBack, className }) => (
    <div className={cn('flex h-full min-h-0 flex-col', className)} data-testid="extension-panel-item">
        <PanelBackBar label="Back" onBack={onBack} />
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-3">
            <div className="flex min-w-0 flex-col gap-2">
                <ItemDetailHeader item={item} />
                {item.description ? (
                    <p className="text-pretty break-words typography-meta text-foreground">{item.description}</p>
                ) : null}
                {item.step ? <p className="truncate font-mono typography-micro text-subtle-foreground">{item.step}</p> : null}
            </div>
            {item.detail?.length ? (
                <ExtensionBlocks blocks={item.detail} sessionId={sessionId} messageId={`${messageId}:${item.id}`} />
            ) : null}
        </div>
    </div>
);

/**
 * A panel an extension declared with `pichamber.panel`, drawn from the live
 * session: its blocks, and a row on its own when one with a detail view is
 * pressed. A panel the session does not have says it is not running there:
 * tabs are per folder and panels per session, so a tab opened in one session
 * can show while another is open, and a saved card can name a panel whose
 * extension is not loaded. Before the session is loaded, nothing shows.
 */
export const ExtensionPanelSurface: React.FC<ExtensionPanelSurfaceProps> = ({ sessionId, panelId, onClose, showBadge, className }) => {
    const panels = useSessionExtensionPanels(sessionId);
    const panel = panels.get(panelId) ?? null;
    const open = useExtensionPanelOpener();
    const loaded = useSessionLoaded(sessionId);
    const hibernated = useSessionHibernated(sessionId);
    const [wakingSessionId, setWakingSessionId] = React.useState<string | null>(null);
    const waking = Boolean(sessionId && wakingSessionId === sessionId);
    const railId = extensionRailId(panelId);
    const selectedId = useSelectedPanelItem(sessionId, railId);
    const messageId = `extension-panel:${panelId}`;

    React.useEffect(() => {
        if (!hibernated && wakingSessionId === sessionId) setWakingSessionId(null);
    }, [hibernated, sessionId, wakingSessionId]);

    const handleWake = React.useCallback(() => {
        if (!sessionId || waking) return;
        const targetSessionId = sessionId;
        setWakingSessionId(targetSessionId);
        void getPiSessionStore().reloadSession(targetSessionId).catch(() => {}).finally(() => {
            setWakingSessionId((current) => (current === targetSessionId ? null : current));
        });
    }, [sessionId, waking]);

    const select = React.useCallback((itemId: string | null) => {
        if (sessionId) usePanelSelection.getState().select(sessionId, railId, itemId);
    }, [railId, sessionId]);

    // A row that went away (or never existed) shows the list instead.
    const selected = panel && selectedId ? findExtensionItem(panel.blocks, selectedId) : null;

    const wakeBanner = hibernated ? (
        <div
            className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/40 px-3 py-2"
            data-testid="extension-panel-hibernated-banner"
        >
            <div className="min-w-0">
                <p className="typography-ui-label font-medium text-foreground">Session paused (idle)</p>
                <p className="typography-micro text-muted-foreground">Wake the session to refresh live extension state.</p>
            </div>
            <Button size="xs" variant="default" disabled={waking} onClick={handleWake}>
                {waking ? 'Waking…' : 'Wake session'}
            </Button>
        </div>
    ) : null;

    if (!panel) {
        if (!loaded) return null;
        if (hibernated) {
            return (
                <div
                    className={cn('flex h-full flex-col items-center justify-center gap-2 p-6 text-center', className)}
                    data-testid="extension-panel-hibernated"
                >
                    <p className="typography-ui-label font-medium text-foreground">Session paused (idle)</p>
                    <p className="max-w-64 text-pretty typography-micro text-muted-foreground">
                        This session unloaded after being idle. Wake it to bring its extension panels back.
                    </p>
                    <div className="flex items-center gap-2">
                        <Button size="xs" variant="default" disabled={waking} onClick={handleWake}>
                            {waking ? 'Waking…' : 'Wake session'}
                        </Button>
                        {onClose ? <Button size="xs" variant="outline" onClick={onClose}>Close</Button> : null}
                    </div>
                </div>
            );
        }
        return (
            <div
                className={cn('flex h-full flex-col items-center justify-center gap-2 p-6 text-center', className)}
                data-testid="extension-panel-absent"
            >
                <p className="typography-ui-label font-medium text-foreground">Not running in this session</p>
                <p className="max-w-64 text-pretty typography-micro text-muted-foreground">
                    It shows here when its extension opens it in this session.
                </p>
                {onClose ? <Button size="xs" variant="outline" onClick={onClose}>Close</Button> : null}
            </div>
        );
    }

    if (panel.html) {
        // The page draws its own list and detail: it reads the open row as
        // `pichamber.item`, and `pichamber.open` on this panel changes it.
        // With a row open, the app's Back bar sits over the page, as over a
        // row of blocks, and takes the page back to its list (`item` null).
        return (
            <div
                className={cn('flex h-full min-h-0 flex-col', className)}
                data-testid="extension-panel"
                data-extension-panel={panel.id}
            >
                {wakeBanner}
                <div className={cn('flex min-h-0 flex-1 flex-col', hibernated && 'pointer-events-none opacity-60 grayscale-[35%]')}>
                    {selectedId ? <PanelBackBar label="Back" onBack={() => select(null)} /> : null}
                    {showBadge && panel.badge && !selectedId ? (
                        <p className="px-3 pt-3 typography-micro text-muted-foreground">{panel.badge}</p>
                    ) : null}
                    <ExtensionFrame
                        title={panel.title}
                        html={panel.html}
                        data={panel.data}
                        item={selectedId}
                        sessionId={sessionId}
                        layout="fill"
                        onOpenPanel={(target, item) => {
                            if (target === panel.id) select(item ?? null);
                            else if (open && panels.has(target)) open(target, item);
                        }}
                    />
                </div>
            </div>
        );
    }

    if (selected) {
        return (
            <div className={cn('flex h-full min-h-0 flex-col', className)} data-testid="extension-panel" data-extension-panel={panel.id}>
                {wakeBanner}
                <div className={cn('flex min-h-0 flex-1 flex-col', hibernated && 'pointer-events-none opacity-60 grayscale-[35%]')}>
                    <ItemDetail item={selected} sessionId={sessionId} messageId={messageId} onBack={() => select(null)} />
                </div>
            </div>
        );
    }

    return (
        <div
            className={cn('flex h-full min-h-0 flex-col', className)}
            data-testid="extension-panel"
            data-extension-panel={panel.id}
        >
            {wakeBanner}
            <div
                className={cn(
                    'flex min-h-0 flex-1 flex-col overflow-y-auto p-3',
                    hibernated && 'pointer-events-none opacity-60 grayscale-[35%]',
                )}
            >
                {showBadge && panel.badge ? (
                    <p className="pb-2 typography-micro text-muted-foreground">{panel.badge}</p>
                ) : null}
                {panel.blocks.length > 0 ? (
                    <ExtensionBlocks
                        blocks={panel.blocks}
                        sessionId={sessionId}
                        messageId={messageId}
                        onOpenItem={(item) => select(item.id)}
                    />
                ) : (
                    <p className="py-6 text-center typography-micro text-muted-foreground">Nothing to show yet</p>
                )}
            </div>
        </div>
    );
};
