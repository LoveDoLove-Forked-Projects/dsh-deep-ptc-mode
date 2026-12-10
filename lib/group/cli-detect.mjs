// Local CLI discovery for Deep Group: finds Codex, Claude Code, and Antigravity CLIs installed on
// this machine. Purely injectable so tests run without touching the host filesystem or PATH.

import { spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';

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

function candidateList(id, { platform, env, home }) {
  const candidates = [];
  const envKey = `DEEP_GROUP_${id.toUpperCase()}_PATH`;
  if (env[envKey]) candidates.push({ path: env[envKey], transport: env[envKey].endsWith('.js') ? 'node-script' : 'binary', source: 'env' });

  const localAppData = env.LOCALAPPDATA || join(home, 'AppData', 'Local');
  const appData = env.APPDATA || join(home, 'AppData', 'Roaming');

  if (id === 'codex') {
    if (platform === 'win32') {
      candidates.push(
        { name: 'codex', source: 'path' },
        ...dshCodexCandidates({ env, home, platform }),
        { path: join(appData, 'npm', 'codex.cmd'), transport: 'binary', source: 'npm-global' },
        { path: join(home, '.local', 'bin', 'codex.exe'), transport: 'binary', source: 'local-bin' },
      );
    } else {
      candidates.push(
        { name: 'codex', source: 'path' },
        ...dshCodexCandidates({ env, home, platform }),
        { path: join(home, '.local', 'bin', 'codex'), transport: 'binary', source: 'local-bin' },
        { path: '/usr/local/bin/codex', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/codex', transport: 'binary', source: 'homebrew' },
      );
    }
  } else if (id === 'claude') {
    if (platform === 'win32') {
      candidates.push(
        { name: 'claude', source: 'path' },
        { path: join(home, '.local', 'bin', 'claude.exe'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.claude', 'local', 'claude.exe'), transport: 'binary', source: 'claude-local' },
        { path: join(appData, 'npm', 'claude.cmd'), transport: 'binary', source: 'npm-global' },
      );
    } else {
      candidates.push(
        { name: 'claude', source: 'path' },
        { path: join(home, '.local', 'bin', 'claude'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.claude', 'local', 'claude'), transport: 'binary', source: 'claude-local' },
        { path: '/usr/local/bin/claude', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/claude', transport: 'binary', source: 'homebrew' },
      );
    }
  } else if (id === 'antigravity') {
    if (platform === 'win32') {
      candidates.push(
        { name: 'agy', source: 'path' },
        { name: 'antigravity', source: 'path' },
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
        { name: 'agy', source: 'path' },
        { name: 'antigravity', source: 'path' },
        { path: join(home, '.local', 'bin', 'agy'), transport: 'binary', source: 'local-bin' },
        { path: join(home, '.gemini', 'antigravity', 'bin', 'agy'), transport: 'binary', source: 'agy-home' },
        { path: '/usr/local/bin/agy', transport: 'binary', source: 'system' },
        { path: '/opt/homebrew/bin/agy', transport: 'binary', source: 'homebrew' },
      );
    }
  }
  return candidates;
}

/**
 * Probe one CLI (`codex`, `claude`, or `antigravity`).
 * @returns `{ id, name, tabZh, tabEn, vendor, available, appOnly, path, transport, source, note }`.
 */
export function detectCli(id, { platform = process.platform, env = process.env, home = homedir(), exists = isFile, where = defaultWhere, customPaths = {} } = {}) {
  const meta = CLI_META[id];
  if (!meta) throw new Error(`Unknown Deep Group CLI: ${id}`);
  const custom = typeof customPaths?.[id] === 'string' ? customPaths[id].trim() : '';
  const list = custom ? [{ path: custom, transport: custom.endsWith('.js') ? 'node-script' : 'binary', source: 'config' }, ...candidateList(id, { platform, env, home })]
    : candidateList(id, { platform, env, home });

  let appFallback;
  for (const entry of list) {
    if (entry.name) {
      for (const found of where(entry.name, platform) ?? []) {
        if (!exists(found)) continue;
        if (id === 'antigravity' && /(?:^|[\\/])antigravity\.exe$/iu.test(found)) {
          appFallback ??= { path: found, transport: 'desktop-app', source: entry.source, appOnly: true };
          continue;
        }
        const transport = found.toLowerCase().endsWith('.js') || found.toLowerCase().endsWith('.mjs') ? 'node-script' : 'binary';
        return { ...meta, available: true, appOnly: false, path: found, transport, source: entry.source, note: '' };
      }
      continue;
    }
    if (!entry.path || !exists(entry.path)) continue;
    if (entry.appOnly) {
      appFallback ??= entry;
      continue;
    }
    return { ...meta, available: true, appOnly: false, path: entry.path, transport: entry.transport ?? 'binary', source: entry.source, note: '' };
  }
  if (appFallback) {
    return {
      ...meta,
      available: false,
      appOnly: true,
      path: appFallback.path,
      transport: appFallback.transport,
      source: appFallback.source,
      note: 'Detected Antigravity desktop app only; install the `agy` CLI (or set DEEP_GROUP_ANTIGRAVITY_PATH) to chat headlessly.',
    };
  }
  return { ...meta, available: false, appOnly: false, path: '', transport: '', source: '', note: '' };
}

/** Probe all supported CLIs in canonical order. */
export function detectClis(options = {}) {
  return CLI_IDS.map(id => detectCli(id, options));
}
