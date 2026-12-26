// In-app updates: feed setup, check, download, and the restart that installs.

import { APP_VERSION, isLinux, isMac, linuxPackageType, state } from './desktop-context.mjs';
import { app, dialog } from 'electron';
import log from 'electron-log/main.js';
import updaterPkg from 'electron-updater';
import { resolvePiChamberDataPath } from '@pi-chamber/web/server/lib/pichamber-data-dir.js';

import {
  checkForCustomSmbUpdate,
  cleanupStagedCustomSmbInstallers,
  launchCustomSmbInstaller,
  resolveCustomSmbUpdaterConfig,
  stageCustomSmbUpdate,
} from './custom-smb-updater.mjs';
import { installLinuxAppImageUpdate } from './linux-appimage-update.mjs';
import { installLinuxPackageUpdate, unescapeUpdaterInstallerPath } from './linux-package-update.mjs';
import { stopServerForQuit } from './local-server.mjs';
import { relaunch } from './quit.mjs';
import { readSettings } from './settings-store.mjs';
import { assertUpdaterCapability } from './updater-capability.mjs';
import { compareReleaseVersions, resolveDesktopUpdateChannel, resolveUpdaterChecks } from './updater-channel.mjs';
import { createDesktopUpdateCoordinator, fetchRelevantChangelogNotes, formatUpdaterReleaseNotes } from './updater-check.mjs';
import { resolveUpdaterFeed } from './updater-feed.mjs';
import { emitToAllWindows, persistWindowState, setTaskbarProgress } from './window-utils.mjs';

const { autoUpdater } = updaterPkg;
const coordinator = createDesktopUpdateCoordinator({ autoUpdater, state, compareVersions: compareReleaseVersions });

const isOfflineModeEnabled = () => {
  const value = process.env.PICHAMBER_OFFLINE;
  return typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase());
};

// The end-to-end build serves one generic feed without channels.
let usesReleaseChannels = false;

const releaseChecks = () => usesReleaseChannels
  ? resolveUpdaterChecks({
      updateChannel: readSettings().desktopUpdateChannel,
      platform: process.platform,
      architecture: process.arch,
    })
  : null;

const assertCanUpdate = () => assertUpdaterCapability({ packaged: app.isPackaged, packageType: linuxPackageType() });

const emitProgress = (event, data) => emitToAllWindows('pichamber:update-progress', { event, data });

export const getUpdateChannel = () => resolveDesktopUpdateChannel(readSettings().desktopUpdateChannel);

export const setupAutoUpdater = () => {
  if (!app.isPackaged) return;
  const customSmbConfig = resolveCustomSmbUpdaterConfig();
  if (customSmbConfig) {
    log.info('[electron] custom SMB updater configured', {
      productName: customSmbConfig.productName,
      sharePaths: customSmbConfig.sharePaths,
      built: customSmbConfig.built || null,
    });
    void cleanupStagedCustomSmbInstallers();
    return;
  }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.fullChangelog = true;
  autoUpdater.disableWebInstaller = false;
  autoUpdater.logger = log;

  const testBuild = typeof __PICHAMBER_UPDATER_E2E_BUILD__ !== 'undefined' && __PICHAMBER_UPDATER_E2E_BUILD__ === true;
  const feed = resolveUpdaterFeed({ testBuild });
  usesReleaseChannels = feed.provider === 'github';
  const [firstCheck] = releaseChecks() || [];
  autoUpdater.allowPrerelease = firstCheck?.allowPrerelease ?? false;
  if (firstCheck) autoUpdater.channel = firstCheck.channel;
  // electron-updater enables downgrades whenever channel is assigned.
  autoUpdater.allowDowngrade = false;
  autoUpdater.setFeedURL(feed);
  log.info('[electron] updater feed configured', {
    provider: feed.provider,
    target: usesReleaseChannels ? `${feed.owner}/${feed.repo}` : feed.url,
    channels: releaseChecks()?.map((check) => check.channel) || ['default'],
  });

  autoUpdater.on('download-progress', ({ total = 0, transferred = 0, bytesPerSecond = 0 }) => {
    setTaskbarProgress(total > 0 ? Math.min(1, transferred / total) : 0.01);
    emitProgress('Progress', {
      chunkLength: Math.round(bytesPerSecond),
      downloaded: Math.round(transferred),
      total: Math.round(total),
    });
  });
  autoUpdater.on('update-downloaded', (info) => {
    log.info(`[electron] update-downloaded version=${info.version}`);
    setTaskbarProgress(-1);
  });
  autoUpdater.on('error', (error) => {
    setTaskbarProgress(-1);
    log.error('[electron] autoUpdater error', error);
  });
};

export const checkForUpdates = async () => {
  if (isOfflineModeEnabled()) {
    return {
      available: false,
      offline: true,
      currentVersion: APP_VERSION,
      version: null,
      body: null,
      date: null,
    };
  }
  const customSmbConfig = resolveCustomSmbUpdaterConfig();
  if (customSmbConfig) {
    const customResult = await checkForCustomSmbUpdate({
      config: customSmbConfig,
      currentVersion: APP_VERSION,
      pendingUpdate: state.pendingUpdate,
      localStampPath: resolvePiChamberDataPath('custom-build.txt'),
    });
    state.pendingUpdate = customResult.pendingUpdate;
    return {
      available: customResult.available,
      currentVersion: customResult.currentVersion,
      version: customResult.available ? customResult.nextVersion : null,
      body: customResult.body,
      date: customResult.date,
    };
  }
  assertCanUpdate();
  const { available, updateInfo, nextVersion } = await coordinator.check({
    currentVersion: APP_VERSION,
    updateChecks: releaseChecks(),
  });
  const range = { fromVersion: APP_VERSION, toVersion: nextVersion, compareVersions: compareReleaseVersions };
  return {
    available,
    currentVersion: APP_VERSION,
    version: available ? nextVersion : null,
    body: await fetchRelevantChangelogNotes(range) || formatUpdaterReleaseNotes(updateInfo?.releaseNotes, range),
    date: updateInfo?.releaseDate || null,
  };
};

export const downloadUpdate = async () => {
  if (isOfflineModeEnabled()) {
    throw new Error('Updates are disabled in offline mode.');
  }
  if (state.pendingUpdate?.customSmb) {
    setTaskbarProgress(0.01);
    try {
      await stageCustomSmbUpdate({
        state,
        onProgress: (payload) => {
          if (payload?.event === 'Progress') {
            const total = Number(payload.data?.total || 0);
            const downloaded = Number(payload.data?.downloaded || 0);
            setTaskbarProgress(total > 0 ? Math.max(0, Math.min(1, downloaded / total)) : 0.01);
          }
          emitProgress(payload?.event, payload?.data ?? {});
        },
      });
      return;
    } finally {
      setTaskbarProgress(-1);
    }
  }
  assertCanUpdate();
  setTaskbarProgress(0.01);
  emitProgress('Started', { contentLength: null });
  try {
    await coordinator.download();
    emitProgress('Finished', {});
  } finally {
    setTaskbarProgress(-1);
  }
};

/** Install the downloaded file; returns how to start the new version. */
const installLinuxUpdate = async () => {
  const packageType = linuxPackageType();
  const downloadedPath = autoUpdater.installerPath;
  if (typeof downloadedPath !== 'string') {
    throw new Error('The downloaded Linux update file is no longer available. Download it again.');
  }
  if (packageType !== 'AppImage') {
    await installLinuxPackageUpdate({ packageType, installerPath: unescapeUpdaterInstallerPath(downloadedPath) });
    return undefined;
  }
  const { version, currentPath } = await installLinuxAppImageUpdate({
    currentPath: process.env.APPIMAGE,
    downloadedPath,
    appDataDirectory: app.getPath('userData'),
    version: state.pendingUpdate.version,
  });
  log.info('[electron] staged Linux AppImage update', { version, currentPath });
  return { execPath: currentPath, args: [] };
};

const installUpdate = async () => {
  if (state.pendingUpdate?.customSmb) {
    void stopServerForQuit();
    await launchCustomSmbInstaller({ pendingUpdate: state.pendingUpdate, log });
    app.exit(0);
    return;
  }
  if (!isLinux) {
    void stopServerForQuit();
    autoUpdater.quitAndInstall();
    return;
  }
  const relaunchOptions = await installLinuxUpdate();
  state.linuxUpdateInProgress = false;
  void stopServerForQuit();
  app.relaunch(relaunchOptions);
  app.exit(0);
};

const reportInstallFailure = (error) => {
  Object.assign(state, {
    installingUpdate: false,
    linuxUpdateInProgress: false,
    quitRequested: false,
    quitConfirmed: false,
  });
  log.error('[electron] installing the update failed', error);
  void dialog.showMessageBox({
    type: 'error',
    title: 'Update failed',
    message: 'PiChamber kept the current version.',
    detail: error instanceof Error ? error.message : String(error),
  });
};

/** Restart the app, installing the downloaded update when there is one. */
export const restartApp = () => {
  if (state.installingUpdate) return;
  const applyUpdate = Boolean(state.pendingUpdate?.downloaded && app.isPackaged);
  log.info(`[electron] restarting applyUpdate=${applyUpdate}`);
  if (applyUpdate) {
    assertCanUpdate();
    if (isMac && !app.isInApplicationsFolder()) {
      throw new Error('Desktop update requires PiChamber.app to be installed in /Applications');
    }
    // Bypass the macOS hide-on-close and quit-confirmation guards while
    // the update installer owns the shutdown sequence.
    state.quitRequested = true;
    state.installingUpdate = true;
    state.linuxUpdateInProgress = isLinux;
    state.quitConfirmationPending = false;
    persistWindowState(state.mainWindow, { immediate: true });
  }
  // Defer so the IPC reply flushes before the app starts shutting down.
  // Without this, quitAndInstall() can race with the renderer's pending
  // invoke and the restart appears to do nothing from the UI side.
  setImmediate(() => {
    if (applyUpdate) installUpdate().catch(reportInstallFailure);
    else relaunch();
  });
};
