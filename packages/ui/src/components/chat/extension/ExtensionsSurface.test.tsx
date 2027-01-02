import { mount, settle } from '@/test-kit/page';
import { FakePi } from '@/sync/__tests__/fake-pi';
import { afterEach, beforeEach, expect, test } from 'bun:test';

import { getPiSessionStore } from '@/apps/pi-session-store';
import { invalidateCommandCatalog } from '@/stores/useCommandCatalogStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { invalidateLoadedExtensions } from '@/stores/useLoadedExtensionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useInputStore } from '@/sync/input-store';
import { ExtensionsSurface } from './ExtensionsSurface';

let pi: FakePi;
let page: Awaited<ReturnType<typeof mount>>;
const initial = useUIStore.getState();
const say = (name: string, payload: object) => settle(() => pi.emit(name, 's1', payload as never));

beforeEach(async () => {
  pi = new FakePi();
  getPiSessionStore().clear();
  useUIStore.setState(initial, true);
  useDirectoryStore.setState({ currentDirectory: '/repo' });
  pi.add('s1');
  await getPiSessionStore().start({ directory: '/repo', sessionId: 's1' });
  page = await mount(<ExtensionsSurface sessionId="s1" />);
});
afterEach(async () => {
  await page.unmount();
  pi.dispose();
});

test('says what would show here while there is nothing; a status is not something', async () => {
  await say('extension.status', { key: 'token-speed', text: 'TPS: 54.2 tok/s' });
  expect(page.has('extensions-surface-empty')).toBe(true);
  expect(page.text()).not.toContain('TPS');
});

test('a widget shows its lines in their colours and folds', async () => {
  await say('extension.widget', { key: 'git-status', placement: 'belowEditor', lines: ['\x1b[38;2;255;100;100m3 files changed\x1b[0m', 'Branch: main'] });
  expect(page.text()).toContain('below editor');
  expect(page.find('3 files changed').style.color).toBe('rgb(255, 100, 100)');
  const title = page.select('[aria-expanded=true]')[0]!;
  await page.click(title);
  expect([title.getAttribute('aria-expanded'), page.has('Branch: main')]).toEqual(['false', false]);
});

test('a panel opens, and leaves the rail and comes back', async () => {
  await say('extension.panel', { id: 'crew', panel: { id: 'crew', title: 'Crew', badge: '3 agents, 1 failed', attention: 'warning', blocks: [] } });
  expect(page.has('Warning')).toBe(true);
  expect(page.text()).toContain('3 agents, 1 failed');
  await page.click('Hide from rail');
  expect(useUIStore.getState().contextRailHidden).toHaveLength(1);
  await page.click('Show on rail');
  expect(useUIStore.getState().contextRailHidden).toHaveLength(0);
});

test('lists loaded extensions and extension commands with Run, Insert, and Manage actions', async () => {
  pi.extensions = [{ id: 'a1b2c3d4e5f60708', name: 'plans-panel' }];
  pi.commands = [
    { name: 'plans', description: 'Open the plans panel', source: 'extension' },
    { name: 'skill:review', description: 'Not an extension command', source: 'skill' },
  ];
  await settle(() => {
    invalidateCommandCatalog('/repo');
    invalidateLoadedExtensions('/repo');
  });
  await settle(20);

  expect(page.text()).toContain('plans-panel');
  expect(page.text()).toContain('/plans');
  expect(page.text()).not.toContain('skill:review');

  await page.click('Run /plans');
  await settle();
  expect(pi.inputs.get('runExtensionCommand')?.[0]?.[0]).toMatchObject({ sessionId: 's1', command: 'plans' });

  await page.click('Insert /plans');
  expect(useInputStore.getState().pendingStarterInsert).toBe('/plans ');

  await page.click('Manage');
  expect(useUIStore.getState().isSettingsDialogOpen).toBe(true);
  expect(useUIStore.getState().settingsPage).toBe('plugins');
});

test('surfaces an extension-list load failure with Retry instead of pretending zero extensions are loaded', async () => {
  await page.unmount();
  pi.dispose();
  pi = new FakePi();
  getPiSessionStore().clear();
  pi.add('s1');
  pi.fail('listExtensions', new Error('daemon offline'), true);
  await getPiSessionStore().start({ directory: '/repo', sessionId: 's1' });
  page = await mount(<ExtensionsSurface sessionId="s1" />);
  await settle(20);

  expect(page.has('extensions-surface-empty')).toBe(false);
  expect(page.text()).toContain('Could not load extension list');

  pi.extensions = [{ id: 'deadbeef01020304', name: 'pve-ai-noc' }];
  await page.click('Retry');
  await settle(20);
  expect(page.text()).toContain('pve-ai-noc');
});
