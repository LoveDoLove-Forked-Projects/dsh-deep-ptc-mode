// A live update keeps modules of the previous version in memory while a Deep PTC conversation is open:
// the new entry then links against them. Every name imported from a file that already existed in an
// earlier release must therefore exist in that release too; new names belong in new files.
//
// The runtime bridges (`export const <name>Runtime = {...}`) carry state between the profile-level
// layers and the preset rows. A module has one instance per file path, so a bridge defined in another
// file would be a second object that an open conversation's old code never sees. Each bridge stays
// defined in the file scripts/runtime-bridges.json records (where the last release defined it; 2.5.1
// moved directRuntime on purpose), and no other file defines one by that name.
//
// Files are scanned recursively and keyed by their path under lib/ (flat files keep their bare name).
//   node scripts/check-live-update.mjs            check against scripts/live-exports.json
//   node scripts/check-live-update.mjs --record   add this version's exports and bridges (run at release)
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const lib = new URL('../lib/', import.meta.url);
const file = new URL('./live-exports.json', import.meta.url);

/** Every .mjs under `root`, keyed by its path relative to `root` with forward slashes. */
export function libSources(root = lib) {
  const names = readdirSync(fileURLToPath(root), { recursive: true }).map(name => String(name).replaceAll('\\', '/'))
    .filter(name => name.endsWith('.mjs')).sort();
  return Object.fromEntries(names.map(name => [name, readFileSync(new URL(name, root), 'utf8')]));
}

export function exportsOf(source) {
  const names = new Set([...source.matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([\w$]+)/gmu)].map(match => match[1]));
  for (const [, list] of source.matchAll(/^export \{([^}]*)\}/gmu)) for (const part of list.split(',')) { const name = part.trim().split(/\s+as\s+/u).at(-1); if (name) names.add(name); }
  return [...names].sort();
}

/** The lib-relative path a relative specifier in `from` names, or undefined when it leaves lib/. */
export function resolveRelative(from, specifier) {
  const target = posix.normalize(posix.join(posix.dirname(from), specifier));
  return target.startsWith('../') ? undefined : target;
}

export function conflicts(oldExports, files = libSources()) {
  const out = [];
  for (const [name, source] of Object.entries(files)) {
    for (const [, list, specifier] of source.matchAll(/^(?:import|export) \{([^}]*)\} from '(\.{1,2}\/[\w./-]+\.mjs)'/gmu)) {
      const from = resolveRelative(name, specifier);
      if (from === undefined || oldExports[from] === undefined) continue;
      for (const part of list.split(',')) { const want = part.trim().split(/\s+as\s+/u)[0]; if (want && !oldExports[from].includes(want)) out.push(`${name}: ${want} from ${from}`); }
    }
  }
  return out;
}

const BRIDGE = /^export const ([a-z]\w*Runtime) = /gmu;

/** Where each bridge is defined now: `{ name: [file, …] }`. */
export function bridgeHomes(files = libSources()) {
  const homes = {};
  for (const [path, source] of Object.entries(files)) for (const [, name] of source.matchAll(BRIDGE)) (homes[name] ??= []).push(path);
  return Object.fromEntries(Object.entries(homes).sort(([a], [b]) => a.localeCompare(b)));
}

/** Recorded bridges that moved or vanished, and any bridge defined in more than one file. */
export function bridgeProblems(recorded, files = libSources()) {
  const out = [];
  const homes = bridgeHomes(files);
  for (const [name, path] of Object.entries(recorded)) {
    if (!homes[name]?.includes(path)) out.push(`${name} must stay defined in ${path}`);
  }
  for (const [name, paths] of Object.entries(homes)) if (paths.length > 1) out.push(`${name} is defined in ${paths.join(', ')}`);
  return out;
}

if (process.argv[1]?.endsWith('check-live-update.mjs')) {
  const bridgesFile = new URL('./runtime-bridges.json', import.meta.url);
  const baseline = JSON.parse(readFileSync(file, 'utf8'));
  const sources = libSources();
  let bridges = JSON.parse(readFileSync(bridgesFile, 'utf8'));
  if (process.argv.includes('--record')) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    baseline[version] = Object.fromEntries(Object.entries(sources).map(([name, source]) => [name, exportsOf(source)]));
    writeFileSync(file, JSON.stringify(baseline));
    // A recorded bridge keeps its home; new bridges join where they are defined now.
    bridges = { ...Object.fromEntries(Object.entries(bridgeHomes(sources)).map(([name, paths]) => [name, paths[0]])), ...bridges };
    writeFileSync(bridgesFile, JSON.stringify(bridges, null, 2) + '\n');
  }
  const reported = new Set();
  const report = line => { if (reported.has(line)) return; reported.add(line); console.log(line); process.exitCode = 1; };
  for (const [version, table] of Object.entries(baseline)) for (const row of conflicts(table, sources)) report(`${version} → here: ${row}`);
  for (const row of bridgeProblems(bridges, sources)) report(`runtime bridge: ${row}`);
}
