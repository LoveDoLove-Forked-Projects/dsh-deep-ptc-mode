// Writes to the stores must survive the moment Windows holds the target open (an antivirus scan or the
// indexer right after the previous write) and still fail on a real error.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWrite, renameRetrying, RENAME_RETRY_MS } from '../lib/core/files.mjs';

const locked = code => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

function flakyRename(failures, code = 'EPERM') {
  const calls = [];
  return { calls, rename: (from, to) => { calls.push([from, to]); if (calls.length <= failures) throw locked(code); } };
}

test('a rename the Windows target refuses for a moment is retried until it goes through', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const { calls, rename } = flakyRename(2, code);
    const waits = [];
    renameRetrying('a.tmp', 'a.json', { rename, wait: ms => waits.push(ms), platform: 'win32' });
    assert.equal(calls.length, 3, code);
    assert.deepEqual(waits, RENAME_RETRY_MS.slice(0, 2), 'the waits grow');
  }
});

test('a lock that does not clear fails after the last retry; other errors and other platforms fail at once', () => {
  const stuck = flakyRename(Infinity);
  assert.throws(() => renameRetrying('a', 'b', { rename: stuck.rename, wait() {}, platform: 'win32' }), /EPERM/u);
  assert.equal(stuck.calls.length, RENAME_RETRY_MS.length + 1);
  const missing = flakyRename(Infinity, 'ENOENT');
  assert.throws(() => renameRetrying('a', 'b', { rename: missing.rename, wait() {}, platform: 'win32' }), /ENOENT/u);
  assert.equal(missing.calls.length, 1, 'a missing file is not a lock');
  const posix = flakyRename(Infinity, 'EACCES');
  assert.throws(() => renameRetrying('a', 'b', { rename: posix.rename, wait() {}, platform: 'linux' }), /EACCES/u);
  assert.equal(posix.calls.length, 1, 'outside Windows a permission error is real');
});

test('atomicWrite rides out the lock, and leaves no temporary file when it gives up', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpt-files-'));
  try {
    const path = join(dir, 'books.json');
    // Refused once, then the real rename goes through.
    const once = flakyRename(1);
    atomicWrite(path, '{"ok":1}', { rename: (from, to) => { once.rename(from, to); return renameSync(from, to); }, wait() {}, platform: 'win32' });
    assert.equal(readFileSync(path, 'utf8'), '{"ok":1}');
    assert.equal(once.calls.length, 2);
    assert.throws(() => atomicWrite(path, '{"ok":2}', { rename: flakyRename(Infinity).rename, wait() {}, platform: 'win32' }), /EPERM/u);
    assert.equal(readFileSync(path, 'utf8'), '{"ok":1}', 'the old content stays');
    assert.deepEqual(readdirSync(dir), ['books.json'], 'no temporary file is left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

