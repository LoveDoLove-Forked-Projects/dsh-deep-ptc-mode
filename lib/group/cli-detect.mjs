// Local CLI discovery for Deep Group: finds Codex, Claude Code, and Antigravity CLIs installed on
// this machine, on Windows and macOS/Linux. Purely injectable so tests run without touching the host
// filesystem, PATH, registry or package database.
//
// Discovery is layered, highest priority first:
//   1. an explicit override (DEEP_GROUP_<ID>_PATH env, then the persisted `customPaths` config) — the
//      guarantee for arbitrary custom install locations;
//   2. the process PATH (`where`/`which`);
//   3. the recovered real PATH (Windows registry user+machine; macOS path_helper / login shell) — covers
//      "installed but the GUI host was not restarted" and custom dirs added to PATH;
//   4. vendor default install dirs, the Codex desktop MSIX package, and the npm global prefix.
// Every probe is exception-free (see platform-probe.mjs), so detection can never crash a route or host.

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, win32, posix } from 'node:path';
import { createRequire } from 'node:module';
import { defaultProbes } from './platform-probe.mjs';

// Build candidate paths with the TARGET platform's separator, not the host's, so discovery is correct
// (and unit-testable) when simulating another OS.
const joiner = platform => (platform === 'win32' ? win32.join : posix.join);

export const CLI_IDS = Object.freeze(['codex', 'claude', 'antigravity']);

export const CLI_META = Object.freeze({
  codex: { id: 'codex', name: 'Codex', tabZh: 'Codex 对话', tabEn: 'Codex Chat', vendor: 'OpenAI' },
  claude: { id: 'claude', name: 'Claude Code', tabZh: 'Claude 对话', tabEn: 'Claude Chat', vendor: 'Anthropic' },
  antigravity: { id: 'antigravity', name: 'Antigravity', tabZh: 'Antigravity 对话', tabEn: 'Antigravity Chat', vendor: 'Google' },
});

function isFile(path) {
  try { return typeof path === 'string' && path.trim() !== '' && existsSync(path) && statSync(path).isFile(); } catch { return false; }
}

function defaultWhere(name, platform = process.platform) {
  try {
    const command = platform === 'win32' ? 'where.exe' : 'which';
    const result = spawnSync(command, [name], { encoding: 'utf8', timeout: 2500, windowsHide: true });
    if (result.status !== 0 || typeof result.stdout !== 'string') return [];
    return result.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function dshCodexCandidates({ env, home, platform }) {
  const out = [];
  const join = joiner(platform);
  // 1. Package-local @openai/codex inside current Node module tree (e.g. DSH desktop profile).
  try {
    const req = createRequire(import.meta.url);
    const pkgPath = req.resolve('@openai/codex/package.json');
    out.push({ path: resolve(dirname(pkgPath), 'bin', 'codex.js'), transport: 'node-script', source: 'dsh-bundled' });
  } catch { /* not in immediate node_modules */ }
  // 2. DSH_HOME profiles (desktop / web) where @deepseek-ai/dsh-subagent-codex installs @openai/codex.
  const dshHome = env.DSH_HOME || join(home, '.dsh');
  for (const profile of ['desktop', 'web']) {
    const base = join(dshHome, 'profiles', profile, 'node_modules');
    if (platform === 'win32') {
      out.push({ path: join(base, '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'), transport: 'binary', source: 'dsh-profile' });
      out.push({ path: join(base, '@openai', 'codex', 'bin', 'codex.js'), transport: 'node-script', source: 'dsh-profile' });
      out.push({ path: join(base, '.bin', 'codex.cmd'), transport: 'binary', source: 'dsh-profile' });
    } else {
      out.push({ path: join(base, '@openai', 'codex', 'bin', 'codex.js'), transport: 'node-script', source: 'dsh-profile' });
      out.push({ path: join(base, '.bin', 'codex'), transport: 'binary', source: 'dsh-profile' });
    }
  }
  return out;
}

const winSuffixes = ['.exe', '.cmd', '.bat', ''];
const posixSuffixes = [''];
const suffixesFor = platform => (platform === 'win32' ? winSuffixes : posixSuffixes);

function candidateList(id, { platform, env, home, pathDirs, msixCodex, npmRoot }) {
  const candidates = [];
  const join = joiner(platform);
  const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');
  const win = platform === 'win32';
  const names = id === 'antigravity' ? ['agy', 'antigravity'] : [id];
  const npmBin = npmRoot ? (win ? join(npmRoot, `${id === 'antigravity' ? 'agy' : id}.cmd`) : join(npmRoot, 'bin', id === 'antigravity' ? 'agy' : id)) : '';

  // Process PATH first, then the recovered real PATH directories.
  for (const name of names) candidates.push({ name, source: 'path' });
  if (pathDirs.length) for (const name of names) candidates.push({ name, dirs: pathDirs, source: 'path-registry' });

  if (id === 'codex') {
    if (win && msixCodex) candidates.push({ path: msixCodex, transport: 'binary', source: 'msix-desktop' });
    candidates.push(...dshCodexCandidates({ env, home, platform }));
    if (npmBin) candidates.push({ path: npmBin, transport: win ? 'binary' : 'binary', source: 'npm-global' });
    if (win) {
      candidates.push(
        { path: join(appData, 'npm', 'codex.cmd'), transport: 'binary', source: 'npm-global' },
        { path: join(appData, 'npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'), transport: 'node-script', source: 'npm-global' },
        { path: join(home, '.local', 'bin', 'codex.exe'), transport: 'binary', source: 'local-bin' },
      );
    } else {
      candidates.push(
        { path: join(home, '.local', 'bin', 'codex'), transport: 'binary', source: 'local-bin' },
        { path: '/usr/local/bin/codex', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/codex', transport: 'binary', source: 'homebrew' },
      );
    }
  } else if (id === 'claude') {
    if (npmBin) candidates.push({ path: npmBin, transport: 'binary', source: 'npm-global' });
    if (win) {
      candidates.push(
        { path: join(home, '.local', 'bin', 'claude.exe'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.claude', 'local', 'claude.exe'), transport: 'binary', source: 'claude-local' },
        { path: join(appData, 'npm', 'claude.cmd'), transport: 'binary', source: 'npm-global' },
        { path: join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'), transport: 'node-script', source: 'npm-global' },
      );
    } else {
      candidates.push(
        { path: join(home, '.local', 'bin', 'claude'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.claude', 'local', 'claude'), transport: 'binary', source: 'claude-local' },
        { path: '/usr/local/bin/claude', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/claude', transport: 'binary', source: 'homebrew' },
      );
    }
  } else if (id === 'antigravity') {
    if (win) {
      candidates.push(
        { path: join(localAppData, 'agy', 'bin', 'agy.exe'), transport: 'binary', source: 'agy-default' },
        { path: join(home, '.local', 'bin', 'agy.exe'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.gemini', 'antigravity', 'bin', 'agy.exe'), transport: 'binary', source: 'agy-home' },
        { path: join(home, '.gemini', 'antigravity', 'bin', 'agy.cmd'), transport: 'binary', source: 'agy-home' },
        { path: join(localAppData, 'Programs', 'antigravity', 'bin', 'agy.exe'), transport: 'binary', source: 'agy-app' },
        { path: join(localAppData, 'Programs', 'antigravity', 'bin', 'antigravity.cmd'), transport: 'binary', source: 'agy-app' },
        { path: join(appData, 'npm', 'agy.cmd'), transport: 'binary', source: 'npm-global' },
        { path: join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'), transport: 'desktop-app', source: 'agy-desktop', appOnly: true },
      );
    } else {
      candidates.push(
        { path: join(home, '.local', 'bin', 'agy'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.gemini', 'antigravity', 'bin', 'agy'), transport: 'binary', source: 'agy-home' },
        { path: '/usr/local/bin/agy', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/agy', transport: 'binary', source: 'homebrew' },
      );
    }
    if (npmBin) candidates.push({ path: npmBin, transport: 'binary', source: 'npm-global' });
  }
  return candidates;
}

function transportFor(path) {
  return /\.(c|m)?js$/iu.test(path) ? 'node-script' : 'binary';
}

/**
 * Probe one CLI (`codex`, `claude`, or `antigravity`). Never throws: an unknown id is the only error.
 * @returns `{ id, name, tabZh, tabEn, vendor, available, appOnly, path, transport, source, note }`.
 */
export function detectCli(id, {
  platform = process.platform, env = process.env, home = homedir(), exists = isFile, where = defaultWhere,
  customPaths = {}, probes = defaultProbes, pathDirs, msixCodex, npmRoot,
} = {}) {
  const meta = CLI_META[id];
  if (!meta) throw new Error(`Unknown Deep Group CLI: ${id}`);

  // Shared probe results may be precomputed by detectClis (so probes run once for all three CLIs).
  let dirs = pathDirs;
  let msix = msixCodex;
  let npm = npmRoot;
  try {
    if (dirs === undefined) dirs = platform === 'win32' ? probes.windowsPathDirs({ env }) : platform === 'darwin' ? probes.macPathDirs({ env, home }) : [];
    if (msix === undefined) msix = platform === 'win32' && id === 'codex' ? probes.msixCodexPath() : '';
    if (npm === undefined) npm = probes.npmGlobalRoot({ env, platform });
  } catch { dirs = dirs ?? []; msix = msix ?? ''; npm = npm ?? ''; }
  dirs = Array.isArray(dirs) ? dirs : [];

  const custom = typeof customPaths?.[id] === 'string' ? customPaths[id].trim() : '';
  const envKey = `DEEP_GROUP_${id.toUpperCase()}_PATH`;
  const overrides = [];
  if (env[envKey]) overrides.push({ path: env[envKey], transport: transportFor(env[envKey]), source: 'env' });
  if (custom) overrides.push({ path: custom, transport: transportFor(custom), source: 'config' });

  const list = [...overrides, ...candidateList(id, { platform, env, home, pathDirs: dirs, msixCodex: msix, npmRoot: npm })];
  const suffixes = suffixesFor(platform);
  const pjoin = joiner(platform);

  let appFallback;
  for (const entry of list) {
    if (entry.name && entry.dirs) {
      for (const dir of entry.dirs) {
        for (const suffix of suffixes) {
          const found = pjoin(dir, entry.name + suffix);
          if (!exists(found)) continue;
          if (id === 'antigravity' && /(?:^|[\\/])antigravity\.exe$/iu.test(found)) {
            appFallback ??= { path: found, transport: 'desktop-app', source: entry.source, appOnly: true };
            continue;
          }
          return { ...meta, available: true, appOnly: false, path: found, transport: transportFor(found), source: entry.source, note: '' };
        }
      }
      continue;
    }
    if (entry.name) {
      for (const found of where(entry.name, platform) ?? []) {
        if (!exists(found)) continue;
        if (id === 'antigravity' && /(?:^|[\\/])antigravity\.exe$/iu.test(found)) {
          appFallback ??= { path: found, transport: 'desktop-app', source: entry.source, appOnly: true };
          continue;
        }
        return { ...meta, available: true, appOnly: false, path: found, transport: transportFor(found), source: entry.source, note: '' };
      }
      continue;
    }
    if (!entry.path || !exists(entry.path)) continue;
    if (entry.appOnly) { appFallback ??= entry; continue; }
    return { ...meta, available: true, appOnly: false, path: entry.path, transport: entry.transport ?? 'binary', source: entry.source, note: '' };
  }
  if (appFallback) {
    return {
      ...meta, available: false, appOnly: true, path: appFallback.path, transport: appFallback.transport, source: appFallback.source,
      note: 'Detected Antigravity desktop app only; install the `agy` CLI (or set DEEP_GROUP_ANTIGRAVITY_PATH) to chat headlessly.',
    };
  }
  return { ...meta, available: false, appOnly: false, path: '', transport: '', source: '', note: '' };
}

/** Probe all supported CLIs in canonical order. Shared probes run once; never throws. */
export function detectClis(options = {}) {
  const { platform = process.platform, env = process.env, home = homedir(), probes = defaultProbes } = options;
  let pathDirs = [];
  let msixCodex = '';
  let npmRoot = '';
  try {
    pathDirs = platform === 'win32' ? probes.windowsPathDirs({ env }) : platform === 'darwin' ? probes.macPathDirs({ env, home }) : [];
    msixCodex = platform === 'win32' ? probes.msixCodexPath() : '';
    npmRoot = probes.npmGlobalRoot({ env, platform });
  } catch { /* best-effort: fall back to PATH + default dirs */ }
  const shared = { ...options, pathDirs, msixCodex, npmRoot };
  return CLI_IDS.map(id => {
    try { return detectCli(id, shared); } catch { return { ...CLI_META[id], available: false, appOnly: false, path: '', transport: '', source: '', note: '' }; }
  });
}