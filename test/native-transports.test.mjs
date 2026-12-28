import assert from 'node:assert/strict';
import test from 'node:test';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { createAcpRunner } from '../lib/native/antigravity-acp.mjs';
import { createClaudeRunner } from '../lib/group/claude-runner.mjs';
import { auxiliaryText } from '../lib/native/auxiliary.mjs';
import { parseClaudeCatalog } from '../lib/group/cli-catalogs.mjs';
import { executionSettings } from '../lib/native/model-turn.mjs';

function fake(onRequest) {
  const p = new EventEmitter();
  p.stdin = new PassThrough();
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.exitCode = null;
  p.kill = () => {
    p.killed = true;
    p.exitCode = 0;
    return true;
  };
  const emit = row => p.stdout.write(JSON.stringify(row) + '\n');
  let buffer = '';
  if (onRequest)
    p.stdin.on('data', data => {
      buffer += data;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const row = JSON.parse(line);
        queueMicrotask(() => onRequest(row, result => emit({ jsonrpc: '2.0', id: row.id, result }), emit));
      }
    });
  return p;
}
const req = {
  purpose: 'translation',
  provider: 'deep-group-codex',
  model: 'test',
  system: 'translate',
  messages: [{ role: 'user', content: [{ type: 'text', text: 'only the request' }] }],
};
const bridge = { url: 'http://127.0.0.1:1', issue: () => 'credential-for-fixture' };
function options(spawn, enabled = true) {
  return {
    api: { enabled: () => true, manager: { getPathDirs: () => [] } },
    enabled: () => enabled,
    spawn,
    directory: {
      exact: async () => ({
        cli: { path: 'fixture.exe' },
        catalog: { isolatedText: true },
        model: 'test',
        effort: 'low',
      }),
    },
  };
}

test('Codex auxiliary: no prompt until tool isolation, empty environment, model and ephemeral thread are confirmed', async () => {
  const calls = [];
  let confirmed = false;
  const spawn = (_cmd, argv, spec) => {
    assert.deepEqual(argv, ['app-server', '--stdio']);
    assert.equal(spec.env.DEEP_GROUP_TOKEN, undefined);
    return fake((r, reply, emit) => {
      calls.push(r);
      if (r.method === 'initialize') reply({});
      if (r.method === 'thread/start') {
        assert.equal(r.params.isolatedDynamicTools, true);
        assert.deepEqual(r.params.environments, []);
        assert.deepEqual(r.params.dynamicTools, []);
        assert.deepEqual(r.params.selectedCapabilityRoots, []);
        assert.ok(!('cwd' in r.params));
        reply({
          model: 'test',
          thread: { id: 'test-thread', ephemeral: true },
          isolatedDynamicTools: confirmed,
          sandbox: { type: 'readOnly' },
          instructionSources: [],
        });
      }
      if (r.method === 'turn/start') {
        assert.equal(r.params.input[0].text, 'only the request');
        reply({ turn: { id: 'act' } });
        emit({
          method: 'item/completed',
          params: { item: { type: 'agentMessage', phase: 'final_answer', text: 'translated' } },
        });
        emit({ method: 'turn/completed', params: { turn: { id: 'act', status: 'completed' } } });
      }
    });
  };
  await assert.rejects(auxiliaryText(req, options(spawn)), /隔离/);
  assert.ok(!calls.some(c => c.method === 'turn/start'));
  confirmed = true;
  assert.equal(await auxiliaryText(req, options(spawn)), 'translated');
  assert.equal(calls.filter(c => c.method === 'turn/start').length, 1);
});

test('disabled and unsupported background jobs fail before launching a CLI, including self-review and compaction', async () => {
  let runs = 0;
  const config = options(() => {
    runs++;
    throw Error('unreachable');
  });
  for (const purpose of ['compaction', 'auto-review', 'unknown', undefined])
    await assert.rejects(auxiliaryText({ ...req, purpose }, config), /Unsupported/);
  await assert.rejects(auxiliaryText(req, options(config.spawn, false)), /Unsupported/);
  await assert.rejects(auxiliaryText({ ...req, provider: 'deep-group-antigravity' }, config), /Unsupported/);
  await assert.rejects(auxiliaryText({ ...req, provider: 'deep-group-opencode' }, config), /Unsupported/);
  await assert.rejects(auxiliaryText({ ...req, tools: [{}] }, config), /text-only/);
  await assert.rejects(
    auxiliaryText({ ...req, messages: [{ role: 'user', content: [{ type: 'image' }] }] }, config),
    /Unsupported/
  );
  assert.equal(runs, 0);
});

test('Claude auxiliary jobs have no enabled tools, persistent session, project cwd or MCP bridge', async () => {
  let dir,
    input = '';
  const config = options((_cmd, args, spec) => {
    dir = spec.cwd;
    assert.ok(existsSync(dir));
    assert.notEqual(dir, process.cwd());
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.ok(
      [
        '--safe-mode',
        '--restricted',
        '--no-session-persistence',
        '--strict-mcp-config',
        '--disable-slash-commands',
      ].every(k => args.includes(k))
    );
    assert.ok(!args.includes('--resume') && !args.includes('--mcp-config'));
    assert.equal(spec.env.DEEP_GROUP_TOKEN, undefined);
    const proc = fake();
    proc.stdin.on('data', data => {
      input += data;
    });
    proc.stdin.on('end', () => {
      proc.stdout.write('{"result":"brief"}');
      proc.emit('close', 0);
    });
    return proc;
  });
  assert.equal(
    await auxiliaryText({ ...req, provider: 'deep-group-claude', purpose: 'timeline-report' }, config),
    'brief'
  );
  assert.equal(input, 'only the request');
  assert.equal(existsSync(dir), false);
});

test('Claude help may wrap the permission list and a partial stream cannot duplicate the completed message', async () => {
  const helpText =
    '  --permission-mode <mode>  For this session\n    (choices: "acceptEdits", "auto",\n      "manual", "dontAsk", "plan")\n  --restricted\n  --tools <list>\n  --strict-mcp-config';
  const catalog = parseClaudeCatalog({ helpText });
  const route = { member: 'claude', model: 'test', catalog };
  assert.equal(executionSettings(route, true).permission, 'acceptEdits');
  assert.equal(executionSettings(route, false).permission, 'plan');
  const chunks = [];
  const runner = createClaudeRunner({
    strictResume: true,
    bridge,
    sessionId: 'one',
    cwd: process.cwd(),
    cli: { path: 'fixture' },
    systemPrompt: 'native instructions',
    spawn: (_cmd, args) => {
      assert.ok(args.includes('--strict-mcp-config') && args.includes('--restricted'));
      assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
      const proc = fake();
      setImmediate(() => {
        for (const text of ['first', 'second']) {
          proc.stdout.write(
            JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { text } } }) + '\n'
          );
          proc.stdout.write(
            JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } }) + '\n'
          );
        }
        proc.emit('exit', 0);
      });
      return proc;
    },
  });
  try {
    const result = await runner.send('test', {
      settings: executionSettings(route, false),
      onDelta: d => chunks.push(d),
    });
    assert.equal(result.text, 'firstsecond');
    assert.deepEqual(chunks, ['first', 'second']);
  } finally {
    runner.stop();
  }
});

test('Antigravity ACP applies model, effort and mode, isolates MCP grants, ignores replay and cancels requests in plan mode', async () => {
  const seen = [],
    deltas = [];
  const opts = [
    { id: 'model', currentValue: 'other' },
    { id: 'thought_level', currentValue: 'medium' },
    { id: 'mode', currentValue: 'auto' },
  ];
  let approvals = 0;
  const runner = createAcpRunner({
    cwd: process.cwd(),
    cli: { path: 'fake-agy' },
    bridge,
    sessionId: 's',
    initialSessionId: 'existing',
    systemPrompt: 'inside dsh',
    requestApproval: async () => {
      approvals++;
      return 'once';
    },
    spawn: (_cmd, args, spec) => {
      assert.ok(args.includes('acp') && args.includes('--sandbox'));
      assert.ok(!JSON.stringify(args).includes('credential'));
      assert.equal(spec.env.DEEP_GROUP_TOKEN, undefined);
      return fake((r, reply, emit) => {
        seen.push(r);
        if (r.method === 'initialize') reply({ agentCapabilities: { loadSession: true } });
        if (r.method === 'session/load') {
          assert.equal(r.params.mcpServers.length, 1);
          assert.equal(r.params.mcpServers[0].name, 'deep_group');
          emit({
            method: 'session/update',
            params: {
              sessionId: 'existing',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } },
            },
          });
          reply({ configOptions: opts });
        }
        if (r.method === 'session/set_config_option') {
          opts.find(o => o.id === r.params.configId).currentValue = r.params.value;
          reply({ configOptions: opts });
        }
        if (r.method === 'session/prompt') {
          assert.deepEqual(
            opts.map(o => o.currentValue),
            ['selected', 'high', 'plan']
          );
          emit({
            id: 4,
            method: 'session/request_permission',
            params: { sessionId: 'existing', options: [{ kind: 'allow_once', optionId: 'yes' }] },
          });
          emit({
            method: 'session/update',
            params: {
              sessionId: 'existing',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'new' } },
            },
          });
          setImmediate(() => reply({ stopReason: 'end_turn' }));
        }
      });
    },
  });
  const result = await runner.send('hello', {
    settings: { model: 'selected', effort: 'high', permission: 'plan' },
    signal: AbortSignal.timeout(2500),
    onDelta: s => deltas.push(s),
  });
  assert.equal(result.text, 'new');
  assert.deepEqual(deltas, ['new']);
  assert.equal(approvals, 0);
  assert.equal(seen.find(x => x.id === 4).result.outcome.outcome, 'cancelled');
  assert.equal(seen.filter(r => r.method === 'session/prompt').length, 1);
});

test('ACP refuses an unconfirmed route without sending a prompt or silently starting another session', async () => {
  const methods = [];
  const runner = createAcpRunner({
    cwd: process.cwd(),
    cli: { path: 'fake-agy' },
    bridge,
    sessionId: 's',
    initialSessionId: 'existing',
    spawn: () =>
      fake((r, reply) => {
        methods.push(r.method);
        reply({ agentCapabilities: { loadSession: false } });
      }),
  });
  await assert.rejects(
    runner.send('hello', { settings: { model: 'selected' }, signal: AbortSignal.timeout(1200) }),
    /不能恢复/
  );
  assert.deepEqual(methods, ['initialize']);
});
