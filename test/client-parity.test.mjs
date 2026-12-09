// The browser client cannot import the server's modules, so it spells the shared names itself: command
// names, record events, route prefixes and the environments a platform offers. These tests keep both
// spellings equal, so a rename on one side cannot silently break the other.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { CARD_COMMAND } from '../lib/interaction/ledger.mjs';
import { LEDGER_EVENT as CARDS_EVENT } from '../lib/interaction/ledger-state.mjs';
import { BRIEF_COMMAND, BRIEF_EVENT } from '../lib/tasks/brief-state.mjs';
import { PROJECT_COMMAND, PROJECT_EVENT, PROPOSAL_EVENT } from '../lib/project/project-context.mjs';
import { SKILL_COMMAND } from '../lib/skill/skill-card.mjs';
import { RESET_COMMAND } from '../lib/tools/tool-catalog.mjs';
import { SLEEP_COMMAND } from '../lib/sleep/sleep-state.mjs';
import { CREATIVE_COMMAND } from '../lib/creative/creative-state.mjs';
import { VIRTUAL_COMMAND } from '../lib/creative/virtual-dsh.mjs';
import { availableEnvironments } from '../lib/preset/model.mjs';

const client = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8');
const server = file => readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8');

test('the client names the same commands the server registers', () => {
  for (const [constant, value] of [['CARD_COMMAND_NAME', CARD_COMMAND], ['SKILL_COMMAND_NAME', SKILL_COMMAND],
    ['BRIEF_COMMAND_NAME', BRIEF_COMMAND], ['PROJECT_COMMAND_NAME', PROJECT_COMMAND]]) {
    assert.ok(client.includes(`const ${constant} = '${value}';`), `${constant} is '${value}'`);
  }
  for (const command of [RESET_COMMAND, SLEEP_COMMAND, CREATIVE_COMMAND, VIRTUAL_COMMAND]) {
    assert.ok(client.includes(`/${command}`), `the client runs /${command}`);
  }
  assert.ok(client.includes(`key: '${VIRTUAL_COMMAND}'`), 'the virtual DSH command row is hidden by its own name');
});

test('the chat nodes match the record events the server appends', () => {
  const prefix = /const prefix = '([^']+)';/u.exec(client)?.[1];
  assert.equal(prefix, 'plugin:dsh-deep-ptc-mode/');
  for (const [suffix, event] of [['cards', CARDS_EVENT], ['brief', BRIEF_EVENT], ['project', PROJECT_EVENT], ['project-proposal', PROPOSAL_EVENT]]) {
    assert.equal(prefix + suffix, event);
    assert.ok(client.includes(`[prefix + '${suffix}']`), `the client follows ${event}`);
  }
});

test('the client calls the routes the server serves', () => {
  for (const [file, route] of [['notify/sound-routes.mjs', '/deep-ptc/sounds'], ['skill/skill-routes.mjs', '/deep-ptc/skills']]) {
    assert.ok(server(file).includes(`const PREFIX = '${route}';`), `${file} serves ${route}`);
    assert.ok(client.includes(`'${route}'`) || client.includes(`'${route}/`), `the client calls ${route}`);
  }
});

test('the settings offer the environments the server accepts on each platform', () => {
  const match = /const allowedEnvironments = platform => platform === 'win32' \? (\[[^\]]*\]) : (\[[^\]]*\]);/u.exec(client);
  assert.ok(match, 'allowedEnvironments is defined');
  const parse = list => JSON.parse(list.replaceAll("'", '"'));
  assert.deepEqual(parse(match[1]), availableEnvironments('win32'));
  assert.deepEqual(parse(match[2]), availableEnvironments('linux'));
  assert.deepEqual(parse(match[2]), availableEnvironments('darwin'));
});
