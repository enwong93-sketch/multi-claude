import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runtimeOf, isMainProcess, endResumeProcesses, antigravityRunning } from '../src/proc.mjs';
import { addRuntime, allRuntimes, validateName, isClaude, isTerminalRuntime, DEFAULTS } from '../src/config.mjs';
import { prepareTerminalRuntime, runtimeHistoryDirs, terminalRuntimeInvocation } from '../src/terminal-runtimes.mjs';

const rts = [
  { name: 'A', userData: 'C:\\Users\\me\\AppData\\Roaming\\Claude', primary: true },
  { name: 'B', userData: 'D:\\Runtimes\\B\\profile' },
  { name: 'C', userData: 'D:\\Runtimes\\C\\profile' },
];
const ID = '6530f31e-d4f4-484a-9374-b4f940e52948';

test('processes are attributed to the right runtime', () => {
  assert.equal(runtimeOf('"C:\\Program Files\\WindowsApps\\Claude_1\\app\\Claude.exe" --user-data-dir="D:\\Runtimes\\B\\profile"', rts).name, 'B');
  assert.equal(runtimeOf('D:\\Runtimes\\C\\profile\\claude-code\\2.1\\x\\claude.exe --output-format stream-json --resume=' + ID, rts).name, 'C');
  assert.equal(runtimeOf('C:\\Users\\me\\AppData\\Roaming\\Claude\\claude-code\\2.1\\x\\claude.exe --output-format stream-json', rts).name, 'A');
  assert.equal(runtimeOf('"C:\\Program Files\\WindowsApps\\Claude_1\\app\\Claude.exe"', rts).name, 'A');
  assert.equal(runtimeOf('Claude.exe --user-data-dir=E:\\other', rts), null);
});

test('main process detection ignores helpers and conversation engines', () => {
  assert.equal(isMainProcess('Claude.exe --user-data-dir=x'), true);
  assert.equal(isMainProcess('Claude.exe --type=renderer'), false);
  assert.equal(isMainProcess('claude.exe --output-format stream-json'), false);
});

test('only the named runtime\'s engine for that conversation is selected', () => {
  const killed = [];
  const orig = process.kill; process.kill = pid => { killed.push(pid); };
  try {
    const list = [
      { pid: 1, cmd: `D:\\Runtimes\\B\\profile\\claude-code\\v\\claude.exe --output-format stream-json --resume=${ID}` },
      { pid: 2, cmd: `C:\\Users\\me\\AppData\\Roaming\\Claude\\claude-code\\v\\claude.exe --output-format stream-json --resume=${ID}` },
      { pid: 3, cmd: `D:\\Runtimes\\B\\profile\\claude-code\\v\\claude.exe --output-format stream-json --resume=11111111-1111-1111-1111-111111111111` },
    ];
    assert.deepEqual(endResumeProcesses('B', ID, rts, list), [1]);
    assert.deepEqual(killed, [1]);
    assert.deepEqual(endResumeProcesses('B', 'not-an-id', rts, list), []);
  } finally { process.kill = orig; }
});

test('runtime names and profiles are validated', () => {
  const cfg = { home: 'D:\\h', ...DEFAULTS, primary: { name: 'A', userData: 'C:\\x\\Claude' }, runtimes: [] };
  assert.throws(() => validateName('bad name'));
  addRuntime(cfg, 'B');
  assert.equal(allRuntimes(cfg).length, 2);
  assert.throws(() => addRuntime(cfg, 'b'), /already exists/);
  assert.throws(() => addRuntime(cfg, 'D', cfg.runtimes[0].profile), /already used/);
});

test('antigravity runtimes: own profile, never treated as Claude, detected by --user-data-dir', () => {
  const cfg = { home: 'D:\\h', ...DEFAULTS, primary: { name: 'A', userData: 'C:\\x\\Claude' }, runtimes: [] };
  const g =addRuntime(cfg, 'G2', undefined, 'antigravity');
  assert.equal(g.app, 'antigravity');
  assert.equal(allRuntimes(cfg).filter(isClaude).length, 1);
  assert.throws(() => addRuntime(cfg, 'X', undefined, 'vscode'), /Unknown app/);
  assert.equal(addRuntime(cfg, 'B').app, undefined); // Claude entries keep the old config shape
  const list = [
    { pid: 1, cmd: `Antigravity.exe --user-data-dir=${g.profile}` },
    { pid: 2, cmd: `Antigravity.exe --type=renderer --user-data-dir=${g.profile}` },
  ];
  assert.equal(antigravityRunning(g.profile, list), true);
  assert.equal(antigravityRunning('D:\\other\\profile', list), false);
  assert.equal(antigravityRunning(g.profile, [list[1]]), false);
});

test('terminal runtimes keep account settings private and share native history without copies', { skip: process.platform !== 'win32' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'mc-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cfg = { home: root, primary: { name: 'A', userData: join(root, 'primary') }, runtimes: [] };
  const env = { USERPROFILE: 'original', OPENAI_API_KEY: 'fixture-only', GOOGLE_APPLICATION_CREDENTIALS: 'fixture-only' };
  for (const [app, surface] of [['codex', undefined], ['antigravity', 'cli']]) {
    const first = addRuntime(cfg, app + '-one', undefined, app, { surface });
    const second = addRuntime(cfg, app + '-two', undefined, app, { surface });
    assert.equal(first.history, second.history);
    assert.ok(isTerminalRuntime(first));
    assert.throws(() => addRuntime(cfg, app + '-bad', undefined, app, { surface, history: join(root, 'elsewhere') }), /same history/);
    const one = prepareTerminalRuntime(first);
    const two = prepareTerminalRuntime(second);
    for (const name of runtimeHistoryDirs(first)) {
      const path = join(one.dir, name), peer = join(two.dir, name);
      assert.ok(lstatSync(path).isSymbolicLink());
      assert.equal(realpathSync(path), realpathSync(peer));
      writeFileSync(join(path, 'fixture'), 'shared');
      assert.equal(readFileSync(join(peer, 'fixture'), 'utf8'), 'shared');
    }
    const auth = app === 'codex' ? 'auth.json' : join('.gemini', 'google_accounts.json');
    writeFileSync(join(one.profile, auth), 'fixture');
    assert.equal(existsSync(join(two.profile, auth)), false);
    const launch = terminalRuntimeInvocation(first, one, { conversation: ID, env });
    if (app === 'codex') {
      assert.equal(launch.env.CODEX_HOME, one.profile);
      assert.equal(launch.env.CODEX_SQLITE_HOME, one.history);
      assert.equal(launch.env.OPENAI_API_KEY, undefined);
      assert.deepEqual(launch.args.slice(-2), ['resume', ID]);
    } else {
      assert.equal(launch.env.USERPROFILE, one.profile);
      assert.equal(launch.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
      assert.deepEqual(launch.args, ['--conversation', ID]);
    }
    assert.deepEqual(prepareTerminalRuntime(first), one);
  }
  const profile = join(root, 'blocked');
  mkdirSync(join(profile, 'sessions'), { recursive: true });
  writeFileSync(join(profile, 'sessions', 'existing'), 'keep');
  assert.throws(() => prepareTerminalRuntime({ app: 'codex', profile, history: join(root, 'other') }), /already contains local state/);
  assert.equal(readFileSync(join(profile, 'sessions', 'existing'), 'utf8'), 'keep');
});
