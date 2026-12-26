import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  buildCustomSmbInstallerArgs,
  checkForCustomSmbUpdate,
  cleanupStagedCustomSmbInstallers,
  formatCustomBuildVersion,
  launchCustomSmbInstaller,
  parseStampText,
  resolveCustomSmbUpdaterConfig,
  resolveLocalCustomBuildStampPath,
  stageCustomSmbUpdate,
} from './custom-smb-updater.mjs';

const noopLog = { info: () => {}, warn: () => {}, error: () => {} };

const createTempDir = async (prefix) => fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));

const sha256Hex = (data) => crypto.createHash('sha256').update(data).digest('hex').toLowerCase();

test('parseStampText parses key=value lines and normalizes sha256 to lowercase', () => {
  const stamp = parseStampText([
    '# comment',
    '',
    'product=PiChamber Custom',
    'version=1.1.3',
    'built=2026-12-17 15:40:00',
    'sha256=AABBCCDD',
  ].join('\r\n'));

  assert.deepEqual(stamp, {
    product: 'PiChamber Custom',
    version: '1.1.3',
    built: '2026-12-17 15:40:00',
    sha256: 'aabbccdd',
  });
});

test('resolveCustomSmbUpdaterConfig handles platform, config file with built/version, invalid JSON, and env override', async () => {
  const dir = await createTempDir('pc-smb-cfg-');
  try {
    assert.equal(resolveCustomSmbUpdaterConfig({ platform: 'darwin', resourcesPath: dir, env: {} }), null);
    assert.equal(resolveCustomSmbUpdaterConfig({ platform: 'win32', resourcesPath: dir, env: {} }), null);

    await fs.promises.writeFile(path.join(dir, 'custom-updater.json'), '{bad json', 'utf8');
    assert.equal(resolveCustomSmbUpdaterConfig({ platform: 'win32', resourcesPath: dir, env: {} }), null);

    await fs.promises.writeFile(
      path.join(dir, 'custom-updater.json'),
      JSON.stringify({
        productName: 'PiChamber Custom',
        version: '1.1.3',
        built: '2026-12-17 15:40:00',
        sharePaths: [' \\\\server\\share ', '\\\\server\\share', 'R:\\Custom', ''],
      }),
      'utf8',
    );
    assert.deepEqual(
      resolveCustomSmbUpdaterConfig({ platform: 'win32', resourcesPath: dir, env: {} }),
      {
        productName: 'PiChamber Custom',
        sharePaths: ['\\\\server\\share', 'R:\\Custom'],
        built: '2026-12-17 15:40:00',
        version: '1.1.3',
      },
    );

    assert.deepEqual(
      resolveCustomSmbUpdaterConfig({
        platform: 'linux',
        resourcesPath: '',
        env: { PICHAMBER_CUSTOM_UPDATE_SHARE: '\\\\override\\share' },
      }),
      {
        productName: 'PiChamber Custom',
        sharePaths: ['\\\\override\\share'],
        built: '',
        version: '',
      },
    );
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

test('resolveLocalCustomBuildStampPath honors PICHAMBER_DATA_DIR and defaults to ~/.config/pichamber', () => {
  assert.equal(
    resolveLocalCustomBuildStampPath({ homedir: path.resolve('home-user'), env: {} }),
    path.join(path.resolve('home-user'), '.config', 'pichamber', 'custom-build.txt'),
  );
  assert.equal(
    resolveLocalCustomBuildStampPath({ homedir: path.resolve('home-user'), env: { PICHAMBER_DATA_DIR: path.resolve('custom-data') } }),
    path.join(path.resolve('custom-data'), 'custom-build.txt'),
  );
});

test('formatCustomBuildVersion formats built timestamp or short sha fallback', () => {
  assert.equal(formatCustomBuildVersion({ version: '1.1.3', built: '2026-12-17 15:40:00' }, '1.1.3'), '1.1.3 (2026-12-17 15:40:00)');
  assert.equal(formatCustomBuildVersion({ version: '1.1.3', sha256: '0123456789abcdef' }, '1.1.3'), '1.1.3 (01234567)');
  assert.equal(formatCustomBuildVersion({}, '1.1.3'), '1.1.3');
});

test('checkForCustomSmbUpdate prefers embedded built timestamp, syncs local stamp when up to date, preserves or drops downloads, and fails cleanly when unreachable', async () => {
  const root = await createTempDir('pc-smb-check-');
  const shareDir = path.join(root, 'share');
  const tempDir = path.join(root, 'tmp');
  const localStampPath = path.join(root, 'cfg', 'custom-build.txt');
  await fs.promises.mkdir(shareDir, { recursive: true });
  await fs.promises.mkdir(tempDir, { recursive: true });

  const installerBytes = Buffer.from('fake-nsis-payload-v1');
  const sha1 = sha256Hex(installerBytes);
  const setupPath = path.join(shareDir, 'pichamber-custom-setup.exe');
  const versionPath = path.join(shareDir, 'version.txt');

  await fs.promises.writeFile(setupPath, installerBytes);
  await fs.promises.writeFile(
    versionPath,
    `product=PiChamber Custom\r\nversion=1.1.3\r\nbuilt=2026-12-17 15:40:00\r\nsha256=${sha1}\r\n`,
    'utf8',
  );

  const config = {
    productName: 'PiChamber Custom',
    sharePaths: [path.join(root, 'missing-share'), shareDir],
    built: '2026-12-17 14:00:00',
    version: '1.1.3',
  };

  try {
    const firstCheck = await checkForCustomSmbUpdate({
      config,
      currentVersion: '1.1.3',
      localStampPath,
    });
    assert.equal(firstCheck.available, true);
    assert.equal(firstCheck.currentVersion, '1.1.3 (2026-12-17 14:00:00)');
    assert.equal(firstCheck.nextVersion, '1.1.3 (2026-12-17 15:40:00)');
    assert.equal(firstCheck.pendingUpdate.customSmb, true);
    assert.equal(firstCheck.pendingUpdate.sha256, sha1);
    assert.match(firstCheck.body, /Custom desktop build available/);

    const state = {
      pendingUpdate: firstCheck.pendingUpdate,
      updateDownloadPromise: null,
      updateDownloadVersion: null,
    };
    await stageCustomSmbUpdate({ state, tempDir });
    assert.equal(state.pendingUpdate.downloaded, true);
    const stagedSetup = state.pendingUpdate.stagedSetupPath;
    assert.equal(fs.existsSync(stagedSetup), true);

    const recheckedSame = await checkForCustomSmbUpdate({
      config,
      currentVersion: '1.1.3',
      pendingUpdate: state.pendingUpdate,
      localStampPath,
    });
    assert.equal(recheckedSame.available, true);
    assert.equal(recheckedSame.pendingUpdate.downloaded, true);
    assert.equal(recheckedSame.pendingUpdate.stagedSetupPath, stagedSetup);

    const newerBytes = Buffer.from('fake-nsis-payload-v2');
    const sha2 = sha256Hex(newerBytes);
    await fs.promises.writeFile(setupPath, newerBytes);
    await fs.promises.writeFile(
      versionPath,
      `product=PiChamber Custom\r\nversion=1.1.4\r\nbuilt=2026-12-17 16:00:00\r\nsha256=${sha2}\r\n`,
      'utf8',
    );
    const recheckedNewer = await checkForCustomSmbUpdate({
      config,
      currentVersion: '1.1.3',
      pendingUpdate: state.pendingUpdate,
      localStampPath,
    });
    assert.equal(recheckedNewer.available, true);
    assert.equal(recheckedNewer.nextVersion, '1.1.4 (2026-12-17 16:00:00)');
    assert.equal(recheckedNewer.pendingUpdate.downloaded, undefined);
    assert.equal(recheckedNewer.pendingUpdate.stagedSetupPath, undefined);

    const upToDate = await checkForCustomSmbUpdate({
      config: { ...config, built: '2026-12-17 16:00:00', version: '1.1.4' },
      currentVersion: '1.1.4',
      pendingUpdate: recheckedNewer.pendingUpdate,
      localStampPath,
    });
    assert.equal(upToDate.available, false);
    assert.equal(upToDate.pendingUpdate, null);
    assert.equal(upToDate.currentVersion, '1.1.4 (2026-12-17 16:00:00)');
    const syncedLocal = await fs.promises.readFile(localStampPath, 'utf8');
    assert.match(syncedLocal, /built=2026-12-17 16:00:00/);

    await assert.rejects(
      checkForCustomSmbUpdate({
        config: { productName: 'PiChamber Custom', sharePaths: [path.join(root, 'offline')] },
        currentVersion: '1.1.3',
        pendingUpdate: recheckedSame.pendingUpdate,
        localStampPath,
      }),
      /custom update share unreachable/,
    );
    assert.equal(recheckedSame.pendingUpdate.downloaded, true);
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('stageCustomSmbUpdate emits progress events, deduplicates concurrent calls, and rejects checksum mismatches', async () => {
  const root = await createTempDir('pc-smb-stage-');
  const shareDir = path.join(root, 'share');
  const tempDir = path.join(root, 'tmp');
  await fs.promises.mkdir(shareDir, { recursive: true });
  await fs.promises.mkdir(tempDir, { recursive: true });

  const payload = Buffer.alloc(128 * 1024, 0x61);
  const sha = sha256Hex(payload);
  const setupPath = path.join(shareDir, 'pichamber-custom-setup.exe');
  const versionFilePath = path.join(shareDir, 'version.txt');
  const stampContent = `product=PiChamber Custom\r\nversion=1.1.3\r\nbuilt=2026-12-17 15:40:00\r\nsha256=${sha}\r\n`;
  await fs.promises.writeFile(setupPath, payload);
  await fs.promises.writeFile(versionFilePath, stampContent, 'utf8');

  try {
    const events = [];
    const state = {
      pendingUpdate: {
        customSmb: true,
        version: '1.1.3 (2026-12-17 15:40:00)',
        sha256: sha,
        setupPath,
        versionFilePath,
        localStampPath: path.join(root, 'custom-build.txt'),
        stampContent,
      },
      updateDownloadPromise: null,
      updateDownloadVersion: null,
    };

    const p1 = stageCustomSmbUpdate({ state, tempDir, onProgress: (evt) => events.push(evt) });
    const p2 = stageCustomSmbUpdate({ state, tempDir, onProgress: (evt) => events.push(evt) });
    state.pendingUpdate = { ...state.pendingUpdate, version: '1.1.4 (other)' };
    await assert.rejects(stageCustomSmbUpdate({ state, tempDir }), /already in progress/);
    state.pendingUpdate = {
      customSmb: true,
      version: '1.1.3 (2026-12-17 15:40:00)',
      sha256: sha,
      setupPath,
      versionFilePath,
      localStampPath: path.join(root, 'custom-build.txt'),
      stampContent,
    };
    await Promise.all([p1, p2]);
    assert.equal(events[0].event, 'Started');
    assert.equal(events[0].data.contentLength, payload.length);
    assert.equal(events[events.length - 1].event, 'Finished');

    const badState = {
      pendingUpdate: {
        customSmb: true,
        version: '1.1.3 (bad)',
        sha256: '0'.repeat(64),
        setupPath,
        versionFilePath,
        localStampPath: path.join(root, 'custom-build.txt'),
        stampContent,
      },
      updateDownloadPromise: null,
      updateDownloadVersion: null,
    };
    await assert.rejects(stageCustomSmbUpdate({ state: badState, tempDir }), /checksum mismatch/);
    assert.equal(badState.pendingUpdate.downloaded, undefined);
    assert.equal(fs.existsSync(path.join(tempDir, 'pichamber-custom-setup-00000000.exe')), false);
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('launchCustomSmbInstaller spawns staged NSIS installer directly without ELECTRON_RUN_AS_NODE', async () => {
  const root = await createTempDir('pc-smb-launch-');
  const stagedSetupPath = path.join(root, 'pichamber-custom-setup-12345678.exe');
  await fs.promises.writeFile(stagedSetupPath, 'stub');

  try {
    assert.deepEqual(buildCustomSmbInstallerArgs(), ['--updated', '--force-run']);
    assert.deepEqual(buildCustomSmbInstallerArgs({ silent: true }), ['--updated', '/S']);
    assert.deepEqual(buildCustomSmbInstallerArgs({ silent: true, forceRunAfter: true }), ['--updated', '/S', '--force-run']);

    let captured = null;
    let unrefCalled = false;
    const fakeSpawn = (file, args, options) => {
      captured = { file, args, options };
      const child = new EventEmitter();
      child.pid = 4321;
      child.unref = () => { unrefCalled = true; };
      queueMicrotask(() => child.emit('spawn'));
      return child;
    };

    const ok = await launchCustomSmbInstaller({
      pendingUpdate: {
        customSmb: true,
        version: '1.1.3 (2026-12-17 15:40:00)',
        stagedSetupPath,
      },
      spawn: fakeSpawn,
      env: { PATH: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1' },
      log: noopLog,
    });

    assert.equal(ok, true);
    assert.equal(unrefCalled, true);
    assert.equal(captured.file, stagedSetupPath);
    assert.deepEqual(captured.args, ['--updated', '--force-run']);
    assert.equal(captured.options.detached, true);
    assert.equal(captured.options.stdio, 'ignore');
    assert.equal(captured.options.env.ELECTRON_RUN_AS_NODE, undefined);

    await assert.rejects(
      launchCustomSmbInstaller({
        pendingUpdate: { customSmb: true, stagedSetupPath: path.join(root, 'missing.exe') },
        spawn: fakeSpawn,
        log: noopLog,
      }),
      /Staged custom update installer is missing/,
    );
  } finally {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
});

test('cleanupStagedCustomSmbInstallers removes only staged custom installer files', async () => {
  const dir = await createTempDir('pc-smb-clean-');
  try {
    const staleSetup = path.join(dir, 'pichamber-custom-setup-abcdef12.exe');
    const staleStamp = path.join(dir, 'pichamber-custom-stamp-abcdef12.txt');
    const unrelated = path.join(dir, 'keep-me.txt');
    await fs.promises.writeFile(staleSetup, 'x');
    await fs.promises.writeFile(staleStamp, 'y');
    await fs.promises.writeFile(unrelated, 'z');

    await cleanupStagedCustomSmbInstallers({ tempDir: dir });

    assert.equal(fs.existsSync(staleSetup), false);
    assert.equal(fs.existsSync(staleStamp), false);
    assert.equal(fs.existsSync(unrelated), true);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});
