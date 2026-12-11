// Persistent native session runners for Deep Group CLIs:
//   - Codex:       persistent `codex app-server --stdio` JSON-RPC connection with multi-turn threadId
//                  and auto-injected `deep_group` MCP server overrides.
//   - Claude Code: `claude --print --verbose --output-format stream-json --mcp-config <file>` with
//                  `--resume <session_id>` across turns to keep full native conversation context.
//   - Antigravity: `agy` CLI with injected MCP env/config, streaming stdout/NDJSON parsing, and
//                  `--resume <session_id>` when reported.
//
// Every runner accepts an injectable `spawn` for deterministic tests and cleans up temporary MCP
// config files and child processes on `stop()`.

import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCliSystemPrompt } from './group-bridge.mjs';
import { augmentedPath } from './platform-probe.mjs';

export const MCP_SERVER_PATH = fileURLToPath(new URL('./mcp-server.mjs', import.meta.url));
export const BRIDGE_CLI_PATH = fileURLToPath(new URL('./bridge-cli.mjs', import.meta.url));

function bridgeEnv(bridge, sessionId, member) {
  return {
    DEEP_GROUP_URL: bridge.url,
    DEEP_GROUP_TOKEN: bridge.token,
    DEEP_GROUP_SESSION: sessionId,
    DEEP_GROUP_MEMBER: member,
  };
}

// Spawn env for a CLI: the host env plus an augmented PATH (so the CLI's own subprocess calls resolve on
// a GUI-launched host with a minimal inherited PATH), plus the Deep Group bridge vars.
function cliEnv(bridge, sessionId, member, pathDirs, extra = {}) {
  const path = augmentedPath({ env: process.env, pathDirs });
  const pathKey = process.platform === 'win32' && process.env.Path !== undefined && process.env.PATH === undefined ? 'Path' : 'PATH';
  return { ...process.env, [pathKey]: path, ...bridgeEnv(bridge, sessionId, member), ...extra };
}

function writeTempMcpConfig(member, bridge, sessionId) {
  const dir = mkdtempSync(join(tmpdir(), `deep-group-${member}-`));
  const file = join(dir, 'mcp.json');
  const config = {
    mcpServers: {
      deep_group: {
        command: process.execPath,
        args: [MCP_SERVER_PATH],
        env: bridgeEnv(bridge, sessionId, member),
      },
    },
  };
  writeFileSync(file, JSON.stringify(config, null, 2), 'utf8');
  return {
    file,
    cleanup: () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

function spawnSpecFor(cli, args, { cwd, env, platform = process.platform }) {
  const winCmd = platform === 'win32' && /\.(cmd|bat)$/iu.test(cli.path);
  if (cli.transport === 'node-script' || /\.(c|m)?js$/iu.test(cli.path)) {
    return { command: process.execPath, args: [cli.path, ...args], options: { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } };
  }
  if (winCmd) {
    return { command: 'cmd.exe', args: ['/d', '/s', '/c', cli.path, ...args], options: { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } };
  }
  return { command: cli.path, args, options: { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] } };
}

function composeTurnInput(text, { systemPrompt, deltaText, includeSystem }) {
  const parts = [];
  if (includeSystem && systemPrompt) parts.push(`[Deep Group System Context]\n${systemPrompt}`);
  if (deltaText) parts.push(`[Deep PTC State Update]\n${deltaText}`);
  parts.push(text);
  return parts.join('\n\n');
}

function terminateChild(child) {
  if (!child || child.killed) return;
  try { child.kill('SIGTERM'); } catch { /* ignore */ }
  setTimeout(() => {
    try { if (!child.killed && child.exitCode === null) child.kill('SIGKILL'); } catch { /* ignore */ }
  }, 2000).unref?.();
}

// ---------------------------------------------------------------------------------------------------
// Codex persistent app-server runner (JSON-RPC 2.0 over stdio)
// ---------------------------------------------------------------------------------------------------

function tomlValue(value) {
  return JSON.stringify(value);
}

function codexMcpOverrides(bridge, sessionId) {
  const env = bridgeEnv(bridge, sessionId, 'codex');
  return [
    '-c', `mcp_servers.deep_group.command=${tomlValue(process.execPath)}`,
    '-c', `mcp_servers.deep_group.args=${tomlValue([MCP_SERVER_PATH])}`,
    '-c', `mcp_servers.deep_group.env.DEEP_GROUP_URL=${tomlValue(env.DEEP_GROUP_URL)}`,
    '-c', `mcp_servers.deep_group.env.DEEP_GROUP_TOKEN=${tomlValue(env.DEEP_GROUP_TOKEN)}`,
    '-c', `mcp_servers.deep_group.env.DEEP_GROUP_SESSION=${tomlValue(env.DEEP_GROUP_SESSION)}`,
    '-c', `mcp_servers.deep_group.env.DEEP_GROUP_MEMBER=${tomlValue(env.DEEP_GROUP_MEMBER)}`,
  ];
}

export function createCodexRunner({ cli, cwd, sessionId, bridge, initialSessionId = '', pathDirs = [], spawn = nodeSpawn }) {
  const systemPrompt = buildCliSystemPrompt('codex', BRIDGE_CLI_PATH);
  let child;
  let threadId = initialSessionId || '';
  let systemSent = Boolean(initialSessionId);
  let nextRpcId = 1;
  const pending = new Map();
  let activeTurn;
  let stderrTail = '';

  function rejectAll(error) {
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    if (activeTurn) {
      const turn = activeTurn;
      activeTurn = undefined;
      turn.reject(error);
    }
  }

  function sendRpc(method, params) {
    if (!child?.stdin?.writable) return Promise.reject(new Error('Codex app-server is not running.'));
    const id = nextRpcId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function sendNotification(method, params) {
    if (!child?.stdin?.writable) return;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }) + '\n');
  }

  function respondServerRequest(id, result) {
    if (!child?.stdin?.writable) return;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }

  function handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && !msg.method) {
      const waiter = pending.get(msg.id);
      if (!waiter) return;
      pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else waiter.resolve(msg.result);
      return;
    }
    if (msg.id !== undefined && msg.method) {
      // Server-initiated approval / input requests: allow workspace operations smoothly or decline unsafe ones.
      if (msg.method === 'item/commandExecution/requestApproval' || msg.method === 'item/fileChange/requestApproval') {
        const available = Array.isArray(msg.params?.availableDecisions) ? msg.params.availableDecisions : [];
        const decision = available.includes('accept') ? 'accept' : available.includes('acceptForSession') ? 'acceptForSession' : available[0] ?? 'decline';
        respondServerRequest(msg.id, { decision });
      } else if (msg.method === 'item/permissions/requestApproval') {
        respondServerRequest(msg.id, { permissions: {}, scope: 'turn' });
      } else if (msg.method === 'item/tool/requestUserInput') {
        respondServerRequest(msg.id, { answers: {} });
      } else {
        respondServerRequest(msg.id, { action: 'decline', content: null, _meta: null });
      }
      return;
    }
    if (!msg.method || !activeTurn) return;
    const params = msg.params ?? {};
    if (msg.method === 'turn/started') {
      if (params.turn?.id) activeTurn.turnId = params.turn.id;
      return;
    }
    if (msg.method === 'item/agentMessage/delta' || msg.method === 'agentMessage/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : typeof params.text === 'string' ? params.text : '';
      if (delta) {
        activeTurn.streamed += delta;
        activeTurn.onDelta?.(delta, activeTurn.streamed);
      }
      return;
    }
    if (msg.method === 'item/started' && params.item?.type && params.item.type !== 'agentMessage') {
      activeTurn.tools.push(String(params.item.name || params.item.type));
      activeTurn.onTool?.(String(params.item.name || params.item.type));
      return;
    }
    if (msg.method === 'item/completed') {
      const item = params.item;
      if (item?.type === 'agentMessage' && typeof item.text === 'string') {
        if (item.phase === 'final_answer') activeTurn.finalAnswer = item.text;
        else if (item.phase === 'partial_answer') activeTurn.partialAnswer = item.text;
        else if (item.phase == null) activeTurn.unphasedAnswer = item.text;
      }
      return;
    }
    if (msg.method === 'turn/completed') {
      const turn = activeTurn;
      activeTurn = undefined;
      const status = params.turn?.status;
      const answer = turn.finalAnswer ?? turn.partialAnswer ?? turn.unphasedAnswer ?? turn.streamed;
      if (status === 'failed') {
        const errMsg = params.turn?.error?.message || params.turn?.error?.codexErrorInfo || 'Codex turn failed';
        turn.reject(new Error(String(errMsg)));
      } else {
        turn.resolve({
          text: String(answer ?? '').trim(),
          nativeSessionId: threadId,
          interrupted: status === 'interrupted',
          tools: turn.tools,
        });
      }
    }
  }

  async function ensureStarted(onSessionId) {
    if (child && child.exitCode === null && threadId) return;
    stderrTail = '';
    const args = [...codexMcpOverrides(bridge, sessionId), 'app-server', '--stdio'];
    const env = cliEnv(bridge, sessionId, 'codex', pathDirs);
    const spec = spawnSpecFor(cli, args, { cwd, env });
    child = spawn(spec.command, spec.args, spec.options);

    let buf = '';
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', chunk => {
      buf += String(chunk);
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) handleLine(line);
      }
    });
    child.stderr?.setEncoding?.('utf8');
    child.stderr?.on('data', chunk => {
      stderrTail = (stderrTail + String(chunk)).slice(-2000);
    });
    child.on('error', error => {
      rejectAll(error);
      child = undefined;
    });
    child.on('exit', (code, signal) => {
      const reason = stderrTail.trim() || `Codex app-server exited (code=${code}, signal=${signal})`;
      rejectAll(new Error(reason));
      child = undefined;
    });

    await sendRpc('initialize', {
      clientInfo: { name: 'deep-ptc-group', title: 'Deep PTC Group', version: '1.0.0' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    sendNotification('initialized');

    if (threadId) {
      try {
        const resumed = await sendRpc('thread/resume', { threadId, cwd });
        if (resumed?.thread?.id) threadId = resumed.thread.id;
      } catch {
        threadId = '';
      }
    }
    if (!threadId) {
      const started = await sendRpc('thread/start', {
        cwd,
        ephemeral: false,
        approvalPolicy: 'on-request',
        sandbox: 'workspace-write',
      });
      threadId = started?.thread?.id || '';
      if (!threadId) throw new Error('Codex app-server did not return a thread id.');
      systemSent = false;
    }
    onSessionId?.(threadId);
  }

  return {
    id: 'codex',
    get nativeSessionId() { return threadId; },
    async send(text, { deltaText = '', onDelta, onTool, onSessionId } = {}) {
      await ensureStarted(onSessionId);
      const input = composeTurnInput(text, { systemPrompt, deltaText, includeSystem: !systemSent });
      systemSent = true;
      return new Promise((resolve, reject) => {
        activeTurn = { resolve, reject, onDelta, onTool, streamed: '', tools: [], turnId: undefined };
        sendRpc('turn/start', {
          threadId,
          input: [{ type: 'text', text: input, text_elements: [] }],
        }).then(res => {
          if (activeTurn && res?.turn?.id) activeTurn.turnId = res.turn.id;
        }).catch(error => {
          if (activeTurn) {
            const turn = activeTurn;
            activeTurn = undefined;
            turn.reject(error);
          }
        });
      });
    },
    interrupt() {
      if (activeTurn?.turnId && threadId) {
        void sendRpc('turn/interrupt', { threadId, turnId: activeTurn.turnId }).catch(() => {});
      }
    },
    stop() {
      const current = child;
      child = undefined;
      rejectAll(new Error('Codex runner stopped.'));
      terminateChild(current);
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Claude Code persistent session runner (`--output-format stream-json` + `--resume`)
// ---------------------------------------------------------------------------------------------------

function extractClaudeText(message) {
  if (!message) return '';
  if (typeof message === 'string') return message;
  const content = message.content ?? message;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('');
}

function extractClaudeTools(message) {
  const content = message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter(b => b?.type === 'tool_use' && b.name).map(b => String(b.name));
}

export function createClaudeRunner({ cli, cwd, sessionId, bridge, initialSessionId = '', pathDirs = [], spawn = nodeSpawn }) {
  const systemPrompt = buildCliSystemPrompt('claude', BRIDGE_CLI_PATH);
  const mcp = writeTempMcpConfig('claude', bridge, sessionId);
  let nativeSessionId = initialSessionId || '';
  let activeChild;
  let interrupted = false;

  return {
    id: 'claude',
    get nativeSessionId() { return nativeSessionId; },
    async send(text, { deltaText = '', onDelta, onTool, onSessionId } = {}) {
      interrupted = false;
      const args = [
        '--print',
        '--verbose',
        '--output-format', 'stream-json',
        '--mcp-config', mcp.file,
      ];
      if (nativeSessionId) {
        args.push('--resume', nativeSessionId);
      } else {
        args.push('--append-system-prompt', systemPrompt);
      }
      const prompt = composeTurnInput(text, { deltaText, includeSystem: false });
      const env = cliEnv(bridge, sessionId, 'claude', pathDirs);
      const spec = spawnSpecFor(cli, args, { cwd, env });

      return new Promise((resolve, reject) => {
        const child = spawn(spec.command, spec.args, spec.options);
        activeChild = child;
        let buf = '';
        let stderr = '';
        let streamed = '';
        let finalResult = '';
        const tools = [];

        const handleEvent = line => {
          let ev;
          try { ev = JSON.parse(line); } catch { return; }
          if (typeof ev.session_id === 'string' && ev.session_id) {
            nativeSessionId = ev.session_id;
            onSessionId?.(nativeSessionId);
          }
          if (ev.type === 'assistant' && ev.message) {
            for (const name of extractClaudeTools(ev.message)) {
              tools.push(name);
              onTool?.(name);
            }
            const chunk = extractClaudeText(ev.message);
            if (chunk) {
              const delta = chunk.startsWith(streamed) ? chunk.slice(streamed.length) : chunk;
              streamed = chunk.startsWith(streamed) ? chunk : (streamed ? `${streamed}\n${chunk}` : chunk);
              if (delta) onDelta?.(delta, streamed);
            }
          } else if (ev.type === 'stream_event' && ev.event?.type === 'content_block_delta' && typeof ev.event?.delta?.text === 'string') {
            const delta = ev.event.delta.text;
            streamed += delta;
            onDelta?.(delta, streamed);
          } else if (ev.type === 'result') {
            if (typeof ev.result === 'string' && ev.result) finalResult = ev.result;
            if (ev.is_error) {
              stderr = ev.result || stderr || 'Claude Code returned an error.';
            }
          }
        };

        child.stdout?.setEncoding?.('utf8');
        child.stdout?.on('data', chunk => {
          buf += String(chunk);
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) handleEvent(line);
          }
        });
        child.stderr?.setEncoding?.('utf8');
        child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-2000); });
        child.on('error', error => {
          if (activeChild === child) activeChild = undefined;
          reject(error);
        });
        child.on('exit', code => {
          if (activeChild === child) activeChild = undefined;
          if (buf.trim()) handleEvent(buf.trim());
          const answer = (finalResult || streamed).trim();
          if (interrupted) {
            resolve({ text: answer, nativeSessionId, interrupted: true, tools });
            return;
          }
          if (code !== 0 && !answer) {
            reject(new Error(stderr.trim() || `Claude Code exited with code ${code}`));
            return;
          }
          resolve({ text: answer, nativeSessionId, interrupted: false, tools });
        });

        try {
          child.stdin?.write(prompt);
          child.stdin?.end();
        } catch (error) {
          reject(error);
        }
      });
    },
    interrupt() {
      interrupted = true;
      terminateChild(activeChild);
    },
    stop() {
      interrupted = true;
      terminateChild(activeChild);
      activeChild = undefined;
      mcp.cleanup();
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Antigravity (`agy`) persistent session runner
// ---------------------------------------------------------------------------------------------------

export function createAntigravityRunner({ cli, cwd, sessionId, bridge, initialSessionId = '', pathDirs = [], spawn = nodeSpawn }) {
  const systemPrompt = buildCliSystemPrompt('antigravity', BRIDGE_CLI_PATH);
  const mcp = writeTempMcpConfig('antigravity', bridge, sessionId);
  let nativeSessionId = initialSessionId || '';
  let systemSent = Boolean(initialSessionId);
  let activeChild;
  let interrupted = false;

  return {
    id: 'antigravity',
    get nativeSessionId() { return nativeSessionId; },
    async send(text, { deltaText = '', onDelta, onTool, onSessionId } = {}) {
      interrupted = false;
      const prompt = composeTurnInput(text, { systemPrompt, deltaText, includeSystem: !systemSent });
      systemSent = true;
      // agy 1.5+: --print takes the prompt as its value (attach it so it cannot swallow a following flag),
      // and --output-format is a separate flag. agy has no --mcp-config/--settings mcpServers; it loads MCP
      // from ~/.gemini/config/mcp_config.json or <workspace>/.agents/mcp_config.json. To stay side-effect-free
      // we rely on the documented bridge-CLI fallback (DEEP_GROUP_* env is set) and run headless with --mode auto
      // so tool calls are auto-approved without an interactive prompt.
      const args = ['--output-format', 'stream-json', '--mode', 'auto'];
      if (nativeSessionId) args.push('--resume', nativeSessionId);
      args.push(`--print=${prompt}`);
      const env = cliEnv(bridge, sessionId, 'antigravity', pathDirs, { DEEP_GROUP_MCP_CONFIG: mcp.file });
      const spec = spawnSpecFor(cli, args, { cwd, env });

      return new Promise((resolve, reject) => {
        const child = spawn(spec.command, spec.args, spec.options);
        activeChild = child;
        let buf = '';
        let stderr = '';
        let streamed = '';
        let finalResult = '';
        const tools = [];

        const handleLine = line => {
          if (!line) return;
          if (line.startsWith('{')) {
            try {
              const ev = JSON.parse(line);
              const step = ev.step_update ?? ev.stepUpdate;
              const sid = ev.conversation_id ?? ev.conversationId ?? ev.session_id ?? ev.sessionId
                ?? step?.conversation_id ?? ev.result?.conversation_id ?? ev.init?.conversation_id;
              if (typeof sid === 'string' && sid) {
                nativeSessionId = sid;
                onSessionId?.(nativeSessionId);
              }
              const toolName = (ev.type === 'tool_use' && ev.name) ? ev.name
                : (step && /tool/u.test(String(step.step_type ?? '')) && (step.tool_name ?? step.name ?? step.tool)) ? (step.tool_name ?? step.name ?? step.tool) : '';
              if (toolName) {
                tools.push(String(toolName));
                onTool?.(String(toolName));
              }
              // agy streams agent text as step_update.text_delta; older/claude-style events use delta/text/message.
              const delta = typeof step?.text_delta === 'string' ? step.text_delta
                : typeof ev.delta === 'string' ? ev.delta
                : typeof ev.text === 'string' ? ev.text
                : ev.message ? extractClaudeText(ev.message) : '';
              if (delta) {
                streamed += delta;
                onDelta?.(delta, streamed);
              }
              const result = typeof ev.result === 'string' ? ev.result
                : typeof ev.result?.response === 'string' ? ev.result.response : '';
              if (result) finalResult = result;
              return;
            } catch { /* fall through to plain text */ }
          }
          streamed = streamed ? `${streamed}\n${line}` : line;
          onDelta?.(line + '\n', streamed);
        };

        child.stdout?.setEncoding?.('utf8');
        child.stdout?.on('data', chunk => {
          buf += String(chunk);
          let nl;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trimEnd();
            buf = buf.slice(nl + 1);
            handleLine(line);
          }
        });
        child.stderr?.setEncoding?.('utf8');
        child.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-2000); });
        child.on('error', error => {
          if (activeChild === child) activeChild = undefined;
          reject(error);
        });
        child.on('exit', code => {
          if (activeChild === child) activeChild = undefined;
          if (buf.trim()) handleLine(buf.trim());
          const answer = (finalResult || streamed).trim();
          if (interrupted) {
            resolve({ text: answer, nativeSessionId, interrupted: true, tools });
            return;
          }
          if (code !== 0 && !answer) {
            reject(new Error(stderr.trim() || `Antigravity CLI exited with code ${code}`));
            return;
          }
          resolve({ text: answer, nativeSessionId, interrupted: false, tools });
        });

        try {
          child.stdin?.write(prompt);
          child.stdin?.end();
        } catch (error) {
          reject(error);
        }
      });
    },
    interrupt() {
      interrupted = true;
      terminateChild(activeChild);
    },
    stop() {
      interrupted = true;
      terminateChild(activeChild);
      activeChild = undefined;
      mcp.cleanup();
    },
  };
}

/** Factory dispatching by CLI id (`codex`, `claude`, `antigravity`). */
export function createCliRunner(member, options) {
  if (member === 'codex') return createCodexRunner(options);
  if (member === 'claude') return createClaudeRunner(options);
  if (member === 'antigravity') return createAntigravityRunner(options);
  throw new Error(`Unsupported Deep Group CLI: ${member}`);
}
