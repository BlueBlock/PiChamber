import { createHash } from 'node:crypto';
import { tmpdir, userInfo } from 'node:os';
import { join, posix, resolve } from 'node:path';

// sun_path holds 108 bytes on Linux and 104 on macOS, including the
// terminating NUL.
export const maxUnixSocketPathBytes = (platform) => (platform === 'darwin' ? 103 : 107);

const getOwnerKey = () => {
  try {
    const info = userInfo();
    const identity = typeof info.uid === 'number' && info.uid >= 0 ? String(info.uid) : info.username;
    return createHash('sha256').update(identity || 'owner').digest('hex').slice(0, 16);
  } catch {
    return 'owner';
  }
};

// sun_path holds 108 bytes on Linux and 104 on macOS, including the
// terminating NUL.
export const maxUnixSocketPathBytes = (platform) => (platform === 'darwin' ? 103 : 107);

export const exceedsUnixSocketPathLimit = (socketPath, platform) => (
  platform !== 'win32'
  && typeof socketPath === 'string'
  && Buffer.byteLength(socketPath) > maxUnixSocketPathBytes(platform)
);

const getWindowsOwnerKey = () => {
  try {
    return createHash('sha256').update(userInfo().username).digest('hex').slice(0, 16);
  } catch {
    return 'owner';
  }
};

const resolveShortPosixRuntimeDir = (preferredRuntimeDir) => {
  const osTmp = tmpdir();
  const base = !osTmp.includes('\\') && Buffer.byteLength(osTmp) <= 32 ? osTmp : '/tmp';
  const hash = createHash('sha256').update(`${preferredRuntimeDir}\0${getOwnerKey()}`).digest('hex').slice(0, 16);
  return posix.join(base, `pc-${hash}`);
};

/**
 * Where one server profile's daemon keeps its files and socket.
 *
 * `runtimeName` names the runtime folder (default: the profile key). Sandbox
 * daemons pass a short one so their socket path fits a Unix socket address.
 *
 * With `isLaunched` the daemon starts through a sandbox launcher and runs
 * untrusted code (the agent's shell commands, project extensions) with
 * read-write access to its own profile folder, so everything there can be
 * forged. What the server must trust about that daemon goes in
 * `<dataDir>/pi/launchers/<profileKey>/` instead: the launcher it spawned, the
 * operation lock, and the credential it sends on every request. No sandbox
 * grant covers that folder, except one that lets the daemon read the
 * credential file. It sits in the data folder rather than the runtime folder
 * so it survives a server restart: the detached daemon outlives the server,
 * and the next one reuses or stops it.
 */
export const resolvePiSessionDaemonPaths = ({ env, dataDir, platform, profile: { profileKey, serverInstanceId }, runtimeName = profileKey, isLaunched }) => {
  const setting = (name) => env[name]?.trim();
  const isWindows = platform === 'win32';
  const piDataDir = join(dataDir, 'pi');
  const profileDir = join(piDataDir, 'daemons', profileKey);
  const serverDir = isLaunched ? join(piDataDir, 'launchers', profileKey) : profileDir;
  const userRuntimeDir = setting('XDG_RUNTIME_DIR');
  const preferredRuntimeDir = userRuntimeDir
    ? join(resolve(userRuntimeDir), 'pichamber', 'pi-daemons', runtimeName)
    : join(dataDir, 'runtime', 'pi-daemons', runtimeName);
  // On POSIX, Unix domain sockets fail with EINVAL/EADDRINUSE when `sun_path`
  // exceeds 107 bytes on Linux (103 on macOS). Main daemons fall back to a
  // deterministic short hashed directory under `/tmp` so deep `XDG_RUNTIME_DIR`
  // or `PICHAMBER_DATA_DIR` paths still boot cleanly. Sandbox daemons keep the
  // configured path so `supervisor.js` can enforce `SANDBOX_ENDPOINT_TOO_LONG`
  // inside their explicit sandbox grant boundary.
  const longestPreferredSocket = isWindows ? '' : join(preferredRuntimeDir, 'open-url.sock');
  const needsShortPosixRuntime = !isWindows
    && !isLaunched
    && Buffer.byteLength(longestPreferredSocket) > maxUnixSocketPathBytes(platform);
  const runtimeDir = needsShortPosixRuntime
    ? resolveShortPosixRuntimeDir(preferredRuntimeDir)
    : preferredRuntimeDir;
  const joinSocket = needsShortPosixRuntime ? posix.join : join;
  const agentDir = setting('PICHAMBER_PI_AGENT_DIR');
  return {
    // An endpoint set by the environment is shared between profiles, each
    // with its own files. A profile never takes over, removes or signals a
    // daemon it cannot sign in to and identify as its own.
    endpoint: setting('PICHAMBER_PI_SESSION_DAEMON_ENDPOINT') || (isWindows
      ? `\\\\.\\pipe\\pichamber-pi-session-daemon-${getWindowsOwnerKey()}-${profileKey}`
      : joinSocket(runtimeDir, 'daemon.sock')),
    agentDir: agentDir ? resolve(agentDir) : undefined,
    piDataDir,
    profileDir,
    runtimeDir,
    credentialFile: join(serverDir, 'session-daemon.key'),
    lockFile: join(serverDir, 'operation.lock'),
    ...(isLaunched ? { launcherFile: join(serverDir, 'launcher.json') } : {}),
    // Open request intake socket (lib/open-url). The server binds it; the
    // daemon points `$BROWSER` children at it. Unused on Windows.
    openUrlSocket: isWindows ? undefined : joinSocket(runtimeDir, 'open-url.sock'),
    stateFile: join(profileDir, 'daemon-state.json'),
    logFile: join(dataDir, 'logs', `pi-daemon-${profileKey}.log`),
    profileKey,
    serverInstanceId,
  };
};
