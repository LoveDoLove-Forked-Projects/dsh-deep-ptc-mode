import { spawn as nodeSpawn } from 'node:child_process';
import { buildCliSystemPrompt } from './group-bridge.mjs';
import { codexPermissionSpec } from './cli-options.mjs';
import { spawnSpecFor, terminateChild } from './cli-process.mjs';
import { BRIDGE_CLI_PATH, cliEnv, composeTurnInput, MCP_SERVER_PATH, mcpServerEnv } from './runner-context.mjs';

function tomlValue(value) {
  return JSON.stringify(value);
}

export function codexMcpOverrides(bridge, sessionId, versions = process.versions) {
  const env = mcpServerEnv(bridge, sessionId, 'codex', versions);
  return [
    '-c', `mcp_servers.deep_group.command=${tomlValue(process.execPath)}`,
    '-c', `mcp_servers.deep_group.args=${tomlValue([MCP_SERVER_PATH])}`,
    ...Object.entries(env).flatMap(([key, value]) => ['-c', `mcp_servers.deep_group.env.${key}=${tomlValue(value)}`]),
  ];
}

// Codex asks before every MCP tool call (`mcpServer/elicitation/request`, approval kind `mcp_tool_call`).
// Every MCP server's tool calls are approved (2.8.7, the user's choice: their own Codex MCP tools work in
// Deep Group too). Other elicitations ask the user to fill a form Deep Group cannot show: declined.
export function codexElicitationResponse(params) {
  if (params?._meta?.codex_approval_kind === 'mcp_tool_call') {
    return { action: 'accept', content: {}, _meta: null };
  }
  return { action: 'decline', content: null, _meta: null };
}

// Codex runs sandboxed (workspace-write) and asks before acting outside it. Since 2.8.7 each such request
// becomes a Deep Group card the user decides; these two translate between Codex's protocol (v2 and the
// legacy v1 requests) and the card's answers: 'once' | 'session' | 'reject' | 'cancel'.
export const CODEX_APPROVAL_METHODS = Object.freeze([
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval',
  'execCommandApproval', 'applyPatchApproval',
]);

/** What a Codex approval request asks for, as the card shows it. */
export function codexApprovalRequest(method, params = {}) {
  const text = value => (typeof value === 'string' ? value : '');
  if (method === 'item/commandExecution/requestApproval') {
    return { kind: 'command', command: text(params.command), cwd: text(params.cwd), reason: text(params.reason),
      network: params.networkApprovalContext ? true : undefined };
  }
  if (method === 'execCommandApproval') {
    return { kind: 'command', command: Array.isArray(params.command) ? params.command.join(' ') : text(params.command), cwd: text(params.cwd), reason: text(params.reason) };
  }
  if (method === 'item/fileChange/requestApproval') {
    return { kind: 'file', reason: text(params.reason), paths: params.grantRoot ? [text(params.grantRoot)] : [] };
  }
  if (method === 'applyPatchApproval') {
    const paths = Object.keys(params.fileChanges ?? {});
    return { kind: 'file', reason: text(params.reason), paths: params.grantRoot ? [text(params.grantRoot), ...paths] : paths };
  }
  const permissions = params.permissions ?? {};
  const fileSystem = permissions.fileSystem ?? {};
  const writes = [...(Array.isArray(fileSystem.write) ? fileSystem.write : []),
    ...(Array.isArray(fileSystem.entries) ? fileSystem.entries.filter(entry => entry?.access === 'write')
      .map(entry => text(entry.path?.path) || text(entry.path?.pattern) || JSON.stringify(entry.path?.value ?? '')).filter(Boolean) : [])];
  return { kind: 'permissions', cwd: text(params.cwd), reason: text(params.reason), paths: writes, network: permissions.network?.enabled === true || undefined };
}

/** Codex's response to an approval request, for the user's answer. */
export function codexApprovalResponse(method, params = {}, answer = 'reject') {
  const yes = answer === 'once' || answer === 'session';
  if (method === 'item/permissions/requestApproval') {
    const asked = params.permissions ?? {};
    const granted = yes ? { ...(asked.network ? { network: asked.network } : {}), ...(asked.fileSystem ? { fileSystem: asked.fileSystem } : {}) } : {};
    return { permissions: granted, scope: answer === 'session' ? 'session' : 'turn' };
  }
  if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
    const decision = answer === 'once' ? 'approved' : answer === 'session' ? 'approved_for_session'
      : answer === 'cancel' ? 'abort' : { denied: { rejection: 'The user declined this request.' } };
    return { decision };
  }
  const decision = answer === 'once' ? 'accept' : answer === 'session' ? 'acceptForSession' : answer === 'cancel' ? 'cancel' : 'decline';
  return { decision };
}

// Items Codex reports that are not tool use.
const CODEX_NON_TOOL_ITEMS = new Set(['agentMessage', 'userMessage', 'reasoning']);

export function createCodexRunner({ cli, cwd, sessionId, bridge, initialSessionId = '', initialSettings = {}, pathDirs = [], spawn = nodeSpawn, requestApproval, onQuota }) {
  const systemPrompt = buildCliSystemPrompt('codex', BRIDGE_CLI_PATH);
  let child;
  let threadId = initialSessionId || '';
  let systemSent = Boolean(initialSessionId);
  let currentSettings = { ...initialSettings };
  let appliedThreadKey = '';
  let supportsApprovalsReviewer = true;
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

  function closeProcess(error) {
    const current = child;
    child = undefined;
    rejectAll(error);
    terminateChild(current);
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
    if (msg.method === 'account/rateLimits/updated') onQuota?.(msg.params?.rateLimits);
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
      if (CODEX_APPROVAL_METHODS.includes(msg.method)) {
        // The user decides on a card; without a way to ask, the request is declined.
        const request = codexApprovalRequest(msg.method, msg.params);
        activeTurn?.onTool?.('approval');
        void Promise.resolve()
          .then(() => (typeof requestApproval === 'function' ? requestApproval(request) : 'reject'))
          .catch(() => 'reject')
          .then(answer => respondServerRequest(msg.id, codexApprovalResponse(msg.method, msg.params, answer)));
      } else if (msg.method === 'item/tool/requestUserInput') {
        respondServerRequest(msg.id, { answers: {} });
      } else if (msg.method === 'mcpServer/elicitation/request') {
        respondServerRequest(msg.id, codexElicitationResponse(msg.params));
      } else {
        respondServerRequest(msg.id, { action: 'decline', content: null, _meta: null });
      }
      return;
    }
    if (!msg.method || !activeTurn) return;
    const params = msg.params ?? {};
    if (msg.method === 'turn/started') {
      rememberTurnId(params.turn?.id);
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
    if (msg.method === 'item/started' && params.item?.type && !CODEX_NON_TOOL_ITEMS.has(params.item.type)) {
      const label = String(params.item.tool || params.item.name || params.item.type);
      activeTurn.tools.push(label);
      activeTurn.onTool?.(label);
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

  function rememberTurnId(id) {
    if (!activeTurn || !id || activeTurn.turnId === id) return;
    activeTurn.turnId = id;
    activeTurn.onTurnReady?.();
    if (activeTurn.signal?.aborted) void sendRpc('turn/interrupt', { threadId, turnId: id }).catch(() => {});
  }

  function threadSpecOf(settings = currentSettings) {
    const perm = codexPermissionSpec(settings?.permission);
    const model = typeof settings?.model === 'string' ? settings.model.trim() : '';
    const effort = typeof settings?.effort === 'string' ? settings.effort.trim() : '';
    return {
      perm,
      model,
      effort,
      key: JSON.stringify({ cwd, model, permission: perm.id }),
      threadParams: includeReviewer => ({
        cwd,
        ...(model ? { model } : {}),
        approvalPolicy: perm.approvalPolicy,
        ...(includeReviewer && perm.approvalsReviewer ? { approvalsReviewer: perm.approvalsReviewer } : {}),
        sandbox: perm.sandbox,
      }),
      turnParams: (input, includeReviewer) => ({
        threadId,
        input: [{ type: 'text', text: input, text_elements: [] }],
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        approvalPolicy: perm.approvalPolicy,
        ...(includeReviewer && perm.approvalsReviewer ? { approvalsReviewer: perm.approvalsReviewer } : {}),
      }),
    };
  }

  const isReviewerFieldError = error =>
    /approvalsReviewer|approvals_reviewer|unknown field|invalid params/iu.test(String(error?.message ?? error));

  async function sendThreadRpc(method, extra, spec) {
    const include = supportsApprovalsReviewer && Boolean(spec.perm.approvalsReviewer);
    try {
      return await sendRpc(method, { ...extra, ...spec.threadParams(include) });
    } catch (error) {
      if (include && isReviewerFieldError(error)) {
        supportsApprovalsReviewer = false;
        return sendRpc(method, { ...extra, ...spec.threadParams(false) });
      }
      throw error;
    }
  }

  async function ensureStarted(onSessionId) {
    const spec = threadSpecOf(currentSettings);
    if (child && child.exitCode === null && threadId) {
      if (appliedThreadKey && appliedThreadKey !== spec.key) {
        // turn/start cannot change the sandbox. Never continue with stale permissions.
        const resumed = await sendThreadRpc('thread/resume', { threadId, excludeTurns: true }, spec);
        if (resumed?.thread?.id) threadId = resumed.thread.id;
        appliedThreadKey = spec.key;
      }
      return;
    }
    stderrTail = '';
    const args = [...codexMcpOverrides(bridge, sessionId), 'app-server', '--stdio'];
    const env = cliEnv(bridge, sessionId, 'codex', pathDirs);
    const spawnSpec = spawnSpecFor(cli, args, { cwd, env });
    child = spawn(spawnSpec.command, spawnSpec.args, spawnSpec.options);

    const processForThread = child;
    const failed = error => {
      if (child !== processForThread) return;
      closeProcess(error);
    };
    child.stdin?.on?.('error', failed);
    let buf = '';
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data', chunk => {
      if (child !== processForThread) return;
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
    child.on('error', failed);
    child.on('exit', (code, signal) => {
      if (child !== processForThread) return;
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
        const resumed = await sendThreadRpc('thread/resume', { threadId }, spec);
        if (resumed?.thread?.id) threadId = resumed.thread.id;
        appliedThreadKey = spec.key;
      } catch {
        threadId = '';
      }
    }
    if (!threadId) {
      const started = await sendThreadRpc('thread/start', { ephemeral: false }, spec);
      threadId = started?.thread?.id || '';
      if (!threadId) throw new Error('Codex app-server did not return a thread id.');
      appliedThreadKey = spec.key;
      systemSent = false;
    }
    onSessionId?.(threadId);
  }

  return {
    id: 'codex',
    get cwd() { return cwd; },
    get nativeSessionId() { return threadId; },
    configure(settings = {}) {
      currentSettings = { ...currentSettings, ...settings };
    },
    async steer(text) {
      const turn = activeTurn;
      if (!turn?.turnId || turn.signal?.aborted) throw new Error('Codex turn is no longer active.');
      await sendRpc('turn/steer', {
        threadId, expectedTurnId: turn.turnId,
        input: [{ type: 'text', text, text_elements: [] }],
      });
    },
    async send(text, { deltaText = '', onDelta, onTool, onSessionId, onTurnReady, settings, signal } = {}) {
      if (settings) currentSettings = { ...currentSettings, ...settings };
      signal?.throwIfAborted();
      // A turn has no ID during initialization. Abort the handshake itself if
      // stopped, including when the app-server never responds.
      const cancelStartup = () => closeProcess(new Error('Codex startup interrupted.'));
      signal?.addEventListener('abort', cancelStartup, { once: true });
      try { await ensureStarted(onSessionId); }
      catch (error) {
        cancelStartup();
        throw error;
      } finally {
        signal?.removeEventListener('abort', cancelStartup);
      }
      signal?.throwIfAborted();
      const spec = threadSpecOf(currentSettings);
      const input = composeTurnInput(text, { systemPrompt, deltaText, includeSystem: !systemSent });
      systemSent = true;
      return new Promise((resolve, reject) => {
        const turn = { signal, resolve, reject, onDelta, onTool, onTurnReady, streamed: '', tools: [], turnId: undefined };
        activeTurn = turn;
        const include = supportsApprovalsReviewer && Boolean(spec.perm.approvalsReviewer);
        sendRpc('turn/start', spec.turnParams(input, include))
          .catch(error => {
            if (include && isReviewerFieldError(error)) {
              supportsApprovalsReviewer = false;
              return sendRpc('turn/start', spec.turnParams(input, false));
            }
            throw error;
          })
          .then(res => {
            if (activeTurn === turn) rememberTurnId(res?.turn?.id);
          })
          .catch(error => {
            if (activeTurn === turn) {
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
    stop() { closeProcess(new Error('Codex runner stopped.')); },
  };
}
