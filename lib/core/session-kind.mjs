// What kind of conversation a session is, from its immutable header.
//
// A file of its own: after a live update, modules of the previous version may still be in memory
// (scripts/check-live-update.mjs), so new names never join an existing file. subagent-interaction.mjs
// keeps exporting isSubagentSession for code that imports it from there.

/** A subagent's conversation: it has a parent session or a delegation depth. */
export function isSubagentSession(session) {
  const header = session?.header;
  return !!header?.parentSession || header?.delegationDepth > 0;
}
