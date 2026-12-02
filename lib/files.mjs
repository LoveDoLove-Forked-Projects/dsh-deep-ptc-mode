// File writes shared by the stores under $DSH_HOME/storages (project cards, skills, sounds).
//
// A file of its own: after a live update, modules of the previous version may still be in memory
// (scripts/check-live-update.mjs), so new names never join an existing file.
import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Write `text` to a fresh temporary file beside `path`, then rename it over `path`. */
export function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = path + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' });
  try { renameSync(temporary, path); }
  catch (error) { try { unlinkSync(temporary); } catch { /* the rename failed first */ } throw error; }
}
