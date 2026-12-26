import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CUSTOM_UPDATER_CONFIG_FILE = 'custom-updater.json';
const CUSTOM_INSTALLER_FILENAME = 'pichamber-custom-setup.exe';
const CUSTOM_STAMP_FILENAME = 'version.txt';
const LOCAL_STAMP_FILENAME = 'custom-build.txt';
const STAGED_FILE_RE = /^pichamber-custom-(?:setup|stamp)-[a-z0-9_-]+\.(?:exe|txt)$/i;
const PROGRESS_THROTTLE_MS = 100;

export const parseStampText = (text) => {
  const result = {};
  if (typeof text !== 'string') return result;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!key) continue;
    result[key] = key === 'sha256' ? value.toLowerCase() : value;
  }
  return result;
};

export const resolveCustomSmbUpdaterConfig = ({
  platform = process.platform,
  resourcesPath = process.resourcesPath,
  env = process.env,
  existsSync = fs.existsSync,
  readFileSync = fs.readFileSync,
} = {}) => {
  const envShare = typeof env?.PICHAMBER_CUSTOM_UPDATE_SHARE === 'string'
    ? env.PICHAMBER_CUSTOM_UPDATE_SHARE.trim()
    : '';
  if (envShare) {
    return {
      productName: 'PiChamber Custom',
      sharePaths: [envShare],
      built: '',
      version: '',
    };
  }
  if (platform !== 'win32' || typeof resourcesPath !== 'string' || !resourcesPath.trim()) {
    return null;
  }
  const configPath = path.join(resourcesPath, CUSTOM_UPDATER_CONFIG_FILE);
  if (!existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.sharePaths)) {
      return null;
    }
    const sharePaths = [];
    const seen = new Set();
    for (const candidate of parsed.sharePaths) {
      if (typeof candidate !== 'string') continue;
      const trimmed = candidate.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      sharePaths.push(trimmed);
    }
    if (sharePaths.length === 0) return null;
    const productName = typeof parsed.productName === 'string' && parsed.productName.trim()
      ? parsed.productName.trim()
      : 'PiChamber Custom';
    const built = typeof parsed.built === 'string' ? parsed.built.trim() : '';
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';
    return { productName, sharePaths, built, version };
  } catch {
    return null;
  }
};

export const resolveLocalCustomBuildStampPath = ({
  homedir = os.homedir(),
  env = process.env,
} = {}) => {
  const dataDirOverride = typeof env?.PICHAMBER_DATA_DIR === 'string'
    ? env.PICHAMBER_DATA_DIR.trim()
    : '';
  if (dataDirOverride) {
    return path.join(path.resolve(dataDirOverride), LOCAL_STAMP_FILENAME);
  }
  return path.join(homedir, '.config', 'pichamber', LOCAL_STAMP_FILENAME);
};

export const formatCustomBuildVersion = (stamp, fallbackVersion) => {
  const base = (typeof stamp?.version === 'string' && stamp.version.trim())
    || (typeof fallbackVersion === 'string' && fallbackVersion.trim())
    || 'unknown';
  const built = typeof stamp?.built === 'string' ? stamp.built.trim() : '';
  if (built) return `${base} (${built})`;
  const sha = typeof stamp?.sha256 === 'string' ? stamp.sha256.trim() : '';
  if (sha) return `${base} (${sha.slice(0, 8)})`;
  return base;
};

const isSameCustomBuild = (shareStamp, localStamp) => {
  if (shareStamp.sha256 && localStamp.sha256) {
    return shareStamp.sha256 === localStamp.sha256;
  }
  if (!shareStamp.sha256) {
    return Boolean(
      shareStamp.version
      && shareStamp.built
      && shareStamp.version === localStamp.version
      && shareStamp.built === localStamp.built
    );
  }
  return false;
};

const syncLocalStampBestEffort = async ({ localStampPath, localText, shareStampText, fsp }) => {
  if (!localStampPath || !shareStampText || localText === shareStampText) return;
  try {
    await fsp.mkdir(path.dirname(localStampPath), { recursive: true });
    await fsp.writeFile(localStampPath, shareStampText, 'utf8');
  } catch {
  }
};

export const checkForCustomSmbUpdate = async ({
  config,
  currentVersion,
  pendingUpdate = null,
  localStampPath = resolveLocalCustomBuildStampPath(),
  fsp = fs.promises,
  existsSync = fs.existsSync,
} = {}) => {
  const sharePaths = Array.isArray(config?.sharePaths) ? config.sharePaths : [];
  let shareDir = null;
  let versionFilePath = null;
  let setupPath = null;

  for (const candidate of sharePaths) {
    const versionCandidate = path.join(candidate, CUSTOM_STAMP_FILENAME);
    const setupCandidate = path.join(candidate, CUSTOM_INSTALLER_FILENAME);
    try {
      await Promise.all([
        fsp.access(versionCandidate, fs.constants.R_OK),
        fsp.access(setupCandidate, fs.constants.R_OK),
      ]);
      shareDir = candidate;
      versionFilePath = versionCandidate;
      setupPath = setupCandidate;
      break;
    } catch {
    }
  }

  if (!shareDir || !versionFilePath || !setupPath) {
    throw new Error('Unable to check for updates (custom update share unreachable)');
  }

  const shareStampText = await fsp.readFile(versionFilePath, 'utf8');
  const shareStamp = parseStampText(shareStampText);

  let localText = null;
  let localStamp = {};
  try {
    localText = await fsp.readFile(localStampPath, 'utf8');
    localStamp = parseStampText(localText);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }

  const embeddedBuilt = typeof config?.built === 'string' ? config.built.trim() : '';
  const embeddedVersion = typeof config?.version === 'string' ? config.version.trim() : '';

  const isSame = embeddedBuilt
    ? (shareStamp.built ? shareStamp.built === embeddedBuilt : isSameCustomBuild(shareStamp, localStamp))
    : isSameCustomBuild(shareStamp, localStamp);

  if (isSame && embeddedBuilt) {
    await syncLocalStampBestEffort({ localStampPath, localText, shareStampText, fsp });
  }

  const available = !isSame;
  const installedVersionLabel = embeddedBuilt
    ? formatCustomBuildVersion({ version: embeddedVersion || currentVersion, built: embeddedBuilt }, currentVersion)
    : ((localStamp.built || localStamp.sha256)
        ? formatCustomBuildVersion(localStamp, currentVersion)
        : currentVersion);
  const nextVersion = available
    ? formatCustomBuildVersion(shareStamp, currentVersion)
    : installedVersionLabel;

  const shareSha = shareStamp.sha256 || '';
  const preserveDownloaded = Boolean(
    available
    && pendingUpdate?.customSmb === true
    && pendingUpdate.downloaded === true
    && pendingUpdate.version === nextVersion
    && pendingUpdate.sha256 === shareSha
    && typeof pendingUpdate.stagedSetupPath === 'string'
    && existsSync(pendingUpdate.stagedSetupPath)
  );

  const body = available
    ? [
        'Custom desktop build available on the local network share.',
        '',
        `- **Share:** \`${shareDir}\``,
        ...(shareStamp.built ? [`- **Built:** ${shareStamp.built}`] : []),
        ...(shareSha ? [`- **SHA-256:** \`${shareSha.slice(0, 12)}\``] : []),
      ].join('\n')
    : null;

  const nextPendingUpdate = available
    ? {
        ...(preserveDownloaded ? pendingUpdate : {}),
        customSmb: true,
        version: nextVersion,
        sha256: shareSha,
        built: shareStamp.built || '',
        shareDir,
        setupPath,
        versionFilePath,
        localStampPath,
        stampContent: shareStampText,
        downgrade: false,
      }
    : null;

  return {
    available,
    currentVersion: installedVersionLabel,
    nextVersion,
    body,
    date: shareStamp.built || null,
    pendingUpdate: nextPendingUpdate,
  };
};

const copyWithHashAndProgress = ({
  sourcePath,
  destPath,
  total,
  fsModule,
  onProgress,
}) => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  const reader = fsModule.createReadStream(sourcePath);
  const writer = fsModule.createWriteStream(destPath);
  let downloaded = 0;
  let lastReportAt = 0;
  let failed = false;

  const fail = (error) => {
    if (failed) return;
    failed = true;
    reader.destroy();
    writer.destroy();
    reject(error);
  };

  reader.on('error', fail);
  writer.on('error', fail);

  reader.on('data', (chunk) => {
    hash.update(chunk);
    downloaded += chunk.length;
    const now = Date.now();
    if (now - lastReportAt >= PROGRESS_THROTTLE_MS || (total > 0 && downloaded >= total)) {
      lastReportAt = now;
      onProgress?.({
        event: 'Progress',
        data: {
          chunkLength: chunk.length,
          downloaded,
          total,
        },
      });
    }
  });

  writer.on('finish', () => {
    if (failed) return;
    resolve(hash.digest('hex').toLowerCase());
  });

  reader.pipe(writer);
});

export const stageCustomSmbUpdate = async ({
  state,
  tempDir = os.tmpdir(),
  onProgress,
  fsModule = fs,
} = {}) => {
  const pendingUpdate = state.pendingUpdate;
  if (!pendingUpdate?.customSmb) {
    throw new Error('No pending custom SMB update');
  }
  if (state.updateDownloadPromise) {
    if (state.updateDownloadVersion !== pendingUpdate.version) {
      throw new Error('Another update download is already in progress. Try again when it finishes.');
    }
    return state.updateDownloadPromise;
  }
  if (pendingUpdate.downloaded && pendingUpdate.stagedSetupPath && fsModule.existsSync(pendingUpdate.stagedSetupPath)) {
    return;
  }

  const runStage = (async () => {
    const stat = await fsModule.promises.stat(pendingUpdate.setupPath);
    const total = Number(stat.size || 0);
    const tag = pendingUpdate.sha256 ? pendingUpdate.sha256.slice(0, 8) : String(Date.now());
    const stagedSetupPath = path.join(tempDir, `pichamber-custom-setup-${tag}.exe`);

    onProgress?.({
      event: 'Started',
      data: { contentLength: total > 0 ? total : null },
    });

    const actualSha = await copyWithHashAndProgress({
      sourcePath: pendingUpdate.setupPath,
      destPath: stagedSetupPath,
      total,
      fsModule,
      onProgress,
    });

    if (pendingUpdate.sha256 && actualSha !== pendingUpdate.sha256) {
      await fsModule.promises.rm(stagedSetupPath, { force: true }).catch(() => {});
      throw new Error('Custom update installer checksum mismatch');
    }

    await fsModule.promises.rm(`${stagedSetupPath}:Zone.Identifier`, { force: true }).catch(() => {});

    if (state.pendingUpdate === pendingUpdate) {
      pendingUpdate.downloaded = true;
      pendingUpdate.stagedSetupPath = stagedSetupPath;
    }

    onProgress?.({
      event: 'Finished',
      data: {},
    });
  })();

  state.updateDownloadPromise = runStage;
  state.updateDownloadVersion = pendingUpdate.version;
  try {
    await runStage;
  } finally {
    state.updateDownloadPromise = null;
    state.updateDownloadVersion = null;
  }
};

export const buildCustomSmbInstallerArgs = ({
  silent = false,
  forceRunAfter = !silent,
} = {}) => {
  const args = ['--updated'];
  if (silent) args.push('/S');
  if (forceRunAfter) args.push('--force-run');
  return args;
};

export const launchCustomSmbInstaller = async ({
  pendingUpdate,
  silent = false,
  forceRunAfter = !silent,
  spawn = childProcess.spawn,
  env = process.env,
  existsSync = fs.existsSync,
  log,
} = {}) => {
  const stagedSetupPath = pendingUpdate?.stagedSetupPath;
  if (typeof stagedSetupPath !== 'string' || !stagedSetupPath || !existsSync(stagedSetupPath)) {
    throw new Error('Staged custom update installer is missing');
  }

  const args = buildCustomSmbInstallerArgs({ silent, forceRunAfter });
  const childEnv = { ...env };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const child = spawn(stagedSetupPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: Boolean(silent),
    env: childEnv,
  });

  if (typeof child?.once === 'function') {
    await new Promise((resolve, reject) => {
      let settled = false;
      const onSpawn = () => {
        if (settled) return;
        settled = true;
        child.removeListener?.('error', onError);
        resolve();
      };
      const onError = (error) => {
        if (settled) return;
        settled = true;
        child.removeListener?.('spawn', onSpawn);
        reject(error);
      };
      child.once('spawn', onSpawn);
      child.once('error', onError);
    });
  }

  child?.unref?.();

  log?.info?.('[electron] launched custom SMB installer', {
    pid: child?.pid ?? null,
    args,
    version: pendingUpdate.version,
  });
  return true;
};

export const cleanupStagedCustomSmbInstallers = async ({
  tempDir = os.tmpdir(),
  fsp = fs.promises,
} = {}) => {
  try {
    const entries = await fsp.readdir(tempDir);
    await Promise.all(
      entries
        .filter((name) => STAGED_FILE_RE.test(name))
        .map((name) => fsp.rm(path.join(tempDir, name), { force: true }).catch(() => {})),
    );
  } catch {
  }
};
