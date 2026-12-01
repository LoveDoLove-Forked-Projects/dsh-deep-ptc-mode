// Which other workspaces' project cards one conversation reads.
//
// Every workspace's cards describe that workspace only. A conversation always reads its own
// workspace's cards; from the side panel the user can add the cards of related workspaces (parent,
// sibling, child, and further up or down). By default a conversation also reads the cards of the
// workspaces nested inside its own, unless the user turns that off. The choice belongs to one
// conversation: two conversations of one workspace can read different sets. It is kept as a plugin
// record in the conversation's log and folded into the project projection (`access`); a subagent
// reads what its parent reads.
//
// Workspaces come from the host's workspace registry. Without one (older hosts, tests) nothing is
// linked and the panel shows no access tree.

import { basename, dirname, join, resolve } from 'node:path';
import { PROJECT_FILE, promptCards } from './project-cards.mjs';
import { within } from './project-workspace.mjs';

export const ACCESS_EVENT = 'plugin:dsh-deep-ptc-mode/project-access';
/** All linked cards together stay below this many characters of the prompt. */
export const MAX_LINKED_PROMPT = 24_000;
// The panel lists at most this many workspaces of one family.
const MAX_NODES = 200;
const MAX_LIST = 200;

const fold = path => process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
export const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && fold(a) === fold(b);
const has = (list, path) => list.some(row => samePath(row, path));

export function blankAccess() {
  return { include: [], exclude: [], noChildren: false };
}

const paths = value => Array.isArray(value)
  ? [...new Map(value.filter(row => typeof row === 'string' && row !== '' && row.length < 4096).map(row => [fold(row), row])).values()].slice(0, MAX_LIST)
  : [];

/** A request or record body as an access choice, or undefined when it is not one. */
export function parseAccess(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return undefined;
  if (data.include !== undefined && !Array.isArray(data.include)) return undefined;
  if (data.exclude !== undefined && !Array.isArray(data.exclude)) return undefined;
  if (data.noChildren !== undefined && typeof data.noChildren !== 'boolean') return undefined;
  return { include: paths(data.include), exclude: paths(data.exclude), noChildren: data.noChildren === true };
}

/** Fold one access record into the project view state. */
export function foldAccess(state, event) {
  const access = parseAccess(event?.data);
  return access === undefined ? state : { ...state, access };
}

function registryRows(ctx) {
  try {
    const rows = ctx?.get?.('workspaceRegistry')?.list?.();
    return Array.isArray(rows) ? rows.filter(row => typeof row?.path === 'string' && row.path !== '') : [];
  } catch { return []; }
}

/**
 * The workspaces related to `root`: the whole tree under its topmost enclosing workspace, plus the
 * top-level workspaces beside that one in the same folder. Each node names its closest enclosing
 * workspace as `parent` (null at the top).
 * @returns `{ self, nodes }`, or undefined without a registry.
 */
export function workspaceFamily(ctx, root) {
  if (typeof root !== 'string' || root === '') return undefined;
  const rows = registryRows(ctx);
  if (rows.length === 0) return undefined;
  const unique = new Map();
  for (const row of rows) if (!unique.has(fold(row.path))) unique.set(fold(row.path), { path: row.path, title: typeof row.title === 'string' && row.title.trim() ? row.title.trim() : basename(row.path) || row.path });
  if (!unique.has(fold(root))) unique.set(fold(root), { path: root, title: basename(root) || root });
  const nodes = [...unique.values()];
  for (const node of nodes) {
    let best;
    for (const other of nodes) {
      if (other !== node && within(other.path, node.path) && (best === undefined || other.path.length > best.path.length)) best = other;
    }
    node.parent = best?.path ?? null;
  }
  const byKey = new Map(nodes.map(node => [fold(node.path), node]));
  const self = byKey.get(fold(root));
  let top = self;
  for (let guard = 0; top.parent !== null && guard < 64; guard++) top = byKey.get(fold(top.parent));
  const folder = fold(dirname(top.path));
  const roots = nodes.filter(node => node.parent === null && (node === top || (fold(dirname(node.path)) === folder && !samePath(node.path, dirname(node.path)))));
  const members = nodes.filter(node => roots.some(row => within(row.path, node.path)));
  // Keep the closest relatives when a family is very large.
  const rank = node => node === self ? 0 : samePath(node.parent, self.path) || samePath(node.path, self.parent) || samePath(node.parent, self.parent) ? 1 : 2;
  const kept = members.length > MAX_NODES ? [...members].sort((a, b) => rank(a) - rank(b)).slice(0, MAX_NODES) : members;
  return { self: self.path, nodes: kept.map(({ path, title, parent }) => ({ path, title, parent })) };
}

/** How `path` relates to the conversation's own workspace `self`. */
export function relationOf(family, path) {
  const self = family.self;
  if (samePath(path, self)) return 'self';
  if (within(self, path)) {
    const node = family.nodes.find(row => samePath(row.path, path));
    return samePath(node?.parent, self) ? 'child' : 'descendant';
  }
  if (within(path, self)) {
    const own = family.nodes.find(row => samePath(row.path, self));
    return samePath(own?.parent, path) ? 'parent' : 'ancestor';
  }
  const own = family.nodes.find(row => samePath(row.path, self));
  const node = family.nodes.find(row => samePath(row.path, path));
  return own && node && (own.parent === null ? node.parent === null : samePath(own.parent, node.parent)) ? 'sibling' : 'related';
}

/** Whether the conversation reads `path`'s cards under `access`; its own workspace always. */
export function readsPath(family, access = blankAccess(), path) {
  if (samePath(path, family.self)) return true;
  if (within(family.self, path) && !access.noChildren) return !has(access.exclude, path);
  return has(access.include, path);
}

/** The workspace roots, other than its own, whose cards the conversation reads. */
export function linkedRoots(family, access) {
  if (family === undefined) return [];
  return family.nodes.filter(node => !samePath(node.path, family.self) && readsPath(family, access, node.path)).map(node => node.path);
}

/** The file holding a workspace's cards. */
export const cardsFileOf = root => join(resolve(root), PROJECT_FILE);

const RELATION_WORDS = { parent: 'parent workspace', ancestor: 'enclosing workspace', child: 'nested workspace', descendant: 'nested workspace (deeper)', sibling: 'sibling workspace', related: 'related workspace' };

/**
 * Linked workspaces' cards for the prompt snapshot, read-only and bounded by MAX_LINKED_PROMPT.
 * @param entries - `[{ root, title, relation, doc }]`, closest relatives first.
 */
export function linkedPromptText(entries) {
  const blocks = [];
  let used = 0;
  const skipped = [];
  for (const entry of entries) {
    if (!(entry.doc?.cards?.length > 0)) continue;
    const file = cardsFileOf(entry.root);
    const body = promptCards(entry.doc, { path: file }).split('\n').slice(1)
      .map(line => line.startsWith('#') ? '#' + line : line);
    const head = `## ${entry.title} (${file}) — ${RELATION_WORDS[entry.relation] ?? RELATION_WORDS.related}`;
    let text = [head, ...body].join('\n');
    const room = MAX_LINKED_PROMPT - used - 400;
    if (room < 600) { skipped.push(file); continue; }
    if (text.length > room) {
      const cut = text.lastIndexOf('\n###', room);
      text = text.slice(0, cut > head.length ? cut : room) + `\n… more cards in ${file}; read that file before relying on them.`;
    }
    blocks.push(text);
    used += text.length + 1;
  }
  if (blocks.length === 0 && skipped.length === 0) return '';
  return ['# Linked project cards — current version; it replaces earlier linked snapshots',
    'The user let this conversation read the cards of these related workspaces. Each block describes its own folder: apply it to work inside that folder, and let this workspace’s own cards decide where they differ. They are read-only here; they are edited from a conversation in their own workspace.',
    ...blocks, ...skipped.length ? [`Not shown for length: ${skipped.join(', ')}. Read those files when the work reaches them.`] : []].join('\n');
}
