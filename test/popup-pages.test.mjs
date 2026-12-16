import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const POPUP = fileURLToPath(new URL('../lib/notify/assets/popup.ps1', import.meta.url));
const POPUP_SOURCE = readFileSync(POPUP, 'utf8');
const POWERSHELL = process.platform === 'win32' ? 'powershell.exe'
  : existsSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe') ? '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe' : undefined;
const ENABLED = process.env.DPT_POPUP_SMOKE === '1';

test('the popup page-turn animation has a definition and uses WPF animation', () => {
  assert.match(POPUP_SOURCE, /function Animate\(/u);
  assert.match(POPUP_SOURCE, /\$element\.BeginAnimation\(/u);
});

function psQuote(value) { return "'" + value.replaceAll("'", "''") + "'"; }
function windowsPath(file) {
  if (process.platform === 'win32') return file;
  return execFileSync('wslpath', ['-w', file], { encoding: 'utf8' }).trim();
}
// Minimal UIAutomation client: snapshot the test window's controls or invoke/toggle one named control.
function ui(action, title, name = '') {
  const source = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "Add-Type -AssemblyName UIAutomationClient",
    "Add-Type -AssemblyName UIAutomationTypes",
    '$AE = [System.Windows.Automation.AutomationElement]',
    '$TS = [System.Windows.Automation.TreeScope]',
    '$title = ' + psQuote(title),
    '$name = ' + psQuote(name),
    '$action = ' + psQuote(action),
    '$root = $AE::RootElement',
    '$cond = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, $title)',
    '$win = $root.FindFirst($TS::Children, $cond)',
    "if ($null -eq $win) { Write-Output '{\"missing\":true}'; exit 0 }",
    "if ($action -eq 'snapshot') {",
    '  $items = @()',
    '  foreach ($el in $win.FindAll($TS::Descendants, [System.Windows.Automation.Condition]::TrueCondition)) {',
    '    $n = $el.Current.Name',
    '    if ([string]::IsNullOrEmpty($n)) { continue }',
    "    $item = @{ name = $n; type = ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', ''); enabled = $el.Current.IsEnabled }",
    '    $pat = $null',
    '    if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pat)) { $item.checked = [string]$pat.Current.ToggleState }',
    '    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$pat)) { $item.value = [string]$pat.Current.Value }',
    '    $items += $item',
    '  }',
    '  @{ items = @($items) } | ConvertTo-Json -Compress -Depth 5',
    '  exit 0',
    '}',
    '$nc = New-Object System.Windows.Automation.PropertyCondition($AE::NameProperty, $name)',
    '$el = $win.FindFirst($TS::Descendants, $nc)',
    "if ($null -eq $el) { Write-Output '{\"missing\":true}'; exit 0 }",
    'try {',
    "  if ($action -eq 'invoke') { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }",
    "  elseif ($action -eq 'toggle') { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle() }",
    '  else { throw "unknown action $action" }',
    "  Write-Output '{\"ok\":true}'",
    "} catch { Write-Output ('{\"error\":' + (ConvertTo-Json $_.Exception.Message -Compress) + '}') }",
  ].join('\n');
  const encoded = Buffer.from(source, 'utf16le').toString('base64');
  const result = spawnSync(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  if (result.status !== 0) return undefined;
  const line = String(result.stdout ?? '').trim().split(/\r?\n/u).filter(Boolean).at(-1);
  try { return JSON.parse(line); } catch { return undefined; }
}
async function waitFor(get, wanted, label, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await get();
    if (wanted(last)) return last;
    await sleep(70);
  }
  throw new Error('timed out waiting for ' + label + ': ' + JSON.stringify(last)?.slice(0, 500));
}

const skip = !ENABLED ? 'set DPT_POPUP_SMOKE=1 to run the real Windows WPF/UIA popup test' : !POWERSHELL ? 'Windows PowerShell is unavailable' : false;
test('multi-question popup pages keep their picks and submit all answers without exiting', { skip, timeout: 30000 }, async () => {
  const title = 'Deep PTC waiting|popup-smoke-' + process.pid + '-' + Date.now();
  const id = 'popup-smoke-card';
  const cwd = process.platform === 'win32' ? process.cwd() : '/mnt/c/Windows/System32';
  const child = spawn(POWERSHELL, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', windowsPath(POPUP)],
    { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let buffered = ''; let stderr = ''; const events = [];
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffered += chunk;
    for (let cut; (cut = buffered.indexOf('\n')) >= 0;) {
      const line = buffered.slice(0, cut).trim(); buffered = buffered.slice(cut + 1);
      if (!line) continue;
      try { events.push(JSON.parse(line)); } catch { /* stderr/error text is reported separately */ }
    }
  });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const snapshot = async () => (await waitFor(() => ui('snapshot', title), value => Array.isArray(value?.items), 'the popup window')).items;
  const has = (items, name) => items.some(item => item.name === name);
  try {
    await waitFor(() => events.find(event => event.event === 'ready') ?? null, Boolean, 'popup ready', 5000);
    send({ op: 'show', id, sessionId: title.split('|')[1], group: 'waiting', kicker: 'smoke', title: 'Two-question popup', subtitle: 'isolated regression data', tone: 'info', blocks: [], note: '',
      labels: { previous: '上一个', next: '下一个', nextQuestion: '下一题', hide: '隐藏', optional: '可选', other: '其他', otherHint: '写下你的想法', text: '文本', number: '数字', date: '日期', time: '时间', app: 'dpt-popup-smoke-no-window' },
      fields: [
        { id: 'q1', prompt: '第一题：选择一个选项', type: 'single', value: '', optional: false, custom: true, placeholder: '', options: [{ value: 'a', label: '选项 A', hint: '' }, { value: 'b', label: '选项 B', hint: '' }] },
        { id: 'q2', prompt: '第二题：还能看到吗', type: 'single', value: '', optional: false, custom: false, placeholder: '', options: [{ value: 'c', label: '选项 C', hint: '' }, { value: 'd', label: '选项 D', hint: '' }] },
      ], buttons: [{ id: 'done', label: '提交', style: 'primary' }], app: 'dpt-popup-smoke-no-window' });
    const first = await snapshot();
    assert.ok(has(first, '1/2') && has(first, '下一题') && has(first, '选项 A'), 'the first question is visible before the turn');
    assert.ok(!has(first, '第二题：还能看到吗'), 'only one question is shown at a time');
    assert.deepEqual(ui('toggle', title, '选项 A'), { ok: true });
    await waitFor(() => ui('snapshot', title), value => value?.items?.some(item => item.name === '选项 A' && item.checked === 'On'), 'option A checked');
    assert.deepEqual(ui('invoke', title, '下一题'), { ok: true });
    const second = await waitFor(() => ui('snapshot', title), value => value?.items?.some(item => item.name === '2/2'), 'page 2').then(value => value.items);
    assert.ok(has(second, '第二题：还能看到吗') && has(second, '提交'), 'the next question is shown after the page turn');
    assert.equal(child.exitCode, null, 'the popup process survives the page turn');
    assert.equal(stderr.trim(), '', 'the animation path logs no error');
    assert.deepEqual(ui('invoke', title, '上一个'), { ok: true });
    const back = await waitFor(() => ui('snapshot', title), value => value?.items?.some(item => item.name === '1/2'), 'page 1 again').then(value => value.items);
    assert.ok(back.some(item => item.name === '选项 A' && item.checked === 'On'), 'the earlier choice is still selected after going back');
    assert.deepEqual(ui('invoke', title, '下一题'), { ok: true });
    await waitFor(() => ui('snapshot', title), value => value?.items?.some(item => item.name === '2/2'), 'page 2 again');
    assert.deepEqual(ui('toggle', title, '选项 C'), { ok: true });
    await waitFor(() => ui('snapshot', title), value => value?.items?.some(item => item.name === '选项 C' && item.checked === 'On'), 'option C checked');
    assert.deepEqual(ui('invoke', title, '提交'), { ok: true });
    const submitted = await waitFor(() => events.find(event => event.event === 'submit') ?? null, Boolean, 'the submit event');
    assert.equal(submitted.id, id);
    assert.equal(submitted.button, 'done');
    assert.deepEqual(submitted.values, { q1: 'a', q2: 'c' });
    assert.equal(child.exitCode, null, 'the popup process stays alive after a valid submit');
    assert.equal(stderr.trim(), '', 'the whole page-turn/submit run leaves stderr empty');
  } finally {
    if (child.exitCode === null) {
      try { send({ op: 'exit' }); child.stdin.end(); } catch { /* already gone */ }
      await Promise.race([once(child, 'exit'), sleep(2000)]);
      if (child.exitCode === null) child.kill();
    }
  }
});
