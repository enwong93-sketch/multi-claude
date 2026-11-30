import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync, readdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { loadConfig, saveConfig, addRuntime, allRuntimes, homeDir, configPath, validateName, isClaude, isTerminalRuntime } from './config.mjs';
import { listClaudeProcesses, runtimeOf, isMainProcess, endResumeProcesses, extraRuntimeRunning, antigravityRunning } from './proc.mjs';
import { createSync, runWatch, discoverSides, fileLogger } from './sync.mjs';
import { findTerminalExe, runTerminalRuntime, sharedAntigravityHistory, sharedCodexHistory } from './terminal-runtimes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'bin', 'multi-claude.mjs');
const psFile = (script, args) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(ROOT, 'scripts', script), ...args], { encoding: 'utf8', windowsHide: true });

export function findClaudeExe() {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-AppxPackage -Name Claude | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation`], { encoding: 'utf8', windowsHide: true }).trim();
  const exe = out && join(out, 'app', 'Claude.exe');
  if (!exe || !existsSync(exe)) throw new Error('The Claude desktop app (Microsoft Store / MSIX package "Claude") was not found.');
  return exe;
}

export function findAntigravityExe(env = process.env) {
  const exe = join(env.LOCALAPPDATA || join(env.USERPROFILE || homedir(), 'AppData', 'Local'), 'Programs', 'antigravity', 'Antigravity.exe');
  if (!existsSync(exe)) throw new Error(`Antigravity was not found at ${exe}.`);
  return exe;
}
const exeOf = rt => isTerminalRuntime(rt) ? findTerminalExe(rt) : isClaude(rt) ? findClaudeExe() : findAntigravityExe();
const appTitle = rt => rt.app === 'codex' ? 'Codex' : isClaude(rt) ? 'Claude' : 'Antigravity';

const need = cfg => { if (!existsSync(configPath(cfg.home))) throw new Error(`No configuration yet. Run: multi-claude init`); };
const logOf = cfg => fileLogger(join(cfg.home, 'sync.log'), cfg.logMaxBytes);
const runtimeByName = (cfg, name) => {
  const rt = allRuntimes(cfg).find(r => r.name.toLowerCase() === String(name).toLowerCase());
  if (!rt) throw new Error(`Unknown runtime "${name}". Known: ${allRuntimes(cfg).map(r => r.name).join(', ')}`);
  return rt;
};

export function cmdInit(args) {
  const home = homeDir(); const cfg = loadConfig(home);
  if (args['primary-name']) { validateName(args['primary-name']); cfg.primary.name = args['primary-name']; }
  if (args['primary-data']) cfg.primary.userData = resolve(args['primary-data']);
  saveConfig(cfg);
  console.log(`Home: ${home}\nConfig: ${configPath(home)}\nPrimary runtime "${cfg.primary.name}" -> ${cfg.primary.userData}\nNext: multi-claude add <name>`);
}

export function writeLauncher(cfg, rt) {
  const dir = join(cfg.home, rt.name); mkdirSync(dir, { recursive: true });
  const vbs = join(dir, 'launch.vbs');
  const q = s => `"""${s}"""`;
  writeFileSync(vbs, `Option Explicit\r\nDim shell\r\nSet shell = CreateObject("WScript.Shell")\r\nshell.Environment("Process")("MULTI_CLAUDE_HOME") = "${cfg.home}"\r\nshell.Run ${q(process.execPath)} & " " & ${q(ENTRY)} & " launch ${rt.name}", ${isTerminalRuntime(rt) ? 1 : 0}, False\r\n`);
  return vbs;
}

export function cmdShortcuts(args) {
  const cfg = loadConfig(); need(cfg);
  const desktop = join(process.env.USERPROFILE || homedir(), 'Desktop');
  const targets = args._[0] ? [runtimeByName(cfg, args._[0])] : allRuntimes(cfg);
  const palette = ['#d97757', ...cfg.runtimes.map(r => r.color || '#555555')];
  for (const rt of targets) {
    const idx = allRuntimes(cfg).indexOf(allRuntimes(cfg).find(r => r.name === rt.name));
    const vbs = writeLauncher(cfg, rt);
    const out = psFile('make-shortcut.ps1', ['-Letter', rt.name, '-Color', rt.color || palette[idx] || '#555555', '-Title', `${appTitle(rt)} ${rt.name}`,
      '-Vbs', vbs, '-IconPath', join(cfg.home, rt.name, 'icon.ico'), '-OutDirs', `${desktop},${join(cfg.home, 'Launchers')}`, '-BaseExe', exeOf(rt)]);
    console.log(out.trim());
  }
  console.log('Pin them to the taskbar yourself (right-click > Pin to taskbar); Windows does not allow scripting that.');
}

export function cmdAdd(args) {
  const name = args._[0]; if (!name) throw new Error('Usage: multi-claude add <name> [--app claude|codex|antigravity] [--surface cli] [--profile <folder>] [--history <folder>] [--exe <path>]');
  const cfg = loadConfig(); need(cfg);
  const app = args.app === undefined ? 'claude' : String(args.app).toLowerCase();
  const rt = addRuntime(cfg, name, args.profile, app, { surface: args.surface, history: args.history, exe: args.exe });
  mkdirSync(rt.profile, { recursive: true });
  saveConfig(cfg);
  console.log(`Added runtime "${rt.name}" with profile ${rt.profile}`);
  if (!args['no-shortcuts']) cmdShortcuts({ _: [rt.name] });
  if (isClaude(rt)) console.log(`Next: multi-claude login ${rt.name}   (opens the runtime and helps the sign-in link reach it)`);
  else if (isTerminalRuntime(rt)) console.log(`Next: multi-claude login ${rt.name}   (private sign-in; shared history: ${rt.history})`);
  else console.log(`Next: multi-claude launch ${rt.name}   (Antigravity desktop window)`);
}

export function cmdRemove(args) {
  const name = args._[0]; const cfg = loadConfig(); need(cfg);
  const rt = runtimeByName(cfg, name);
  if (rt.primary) throw new Error('The primary runtime cannot be removed.');
  cfg.runtimes = cfg.runtimes.filter(r => r.name !== rt.name); saveConfig(cfg);
  console.log(`Removed "${rt.name}" from the configuration. Its profile folder ${rt.profile} and any shortcuts were left untouched.`);
}

export function cmdList() {
  const cfg = loadConfig(); need(cfg);
  for (const r of allRuntimes(cfg)) console.log(`${r.primary ? '*' : ' '} ${r.name.padEnd(12)} ${(r.app || 'claude').padEnd(12)} ${r.userData}`);
}

function startApp(rt) {
  const exe = exeOf(rt);
  const argv = rt.primary ? [] : [`--user-data-dir=${rt.userData}`];
  spawn(exe, argv, { detached: true, stdio: 'ignore' }).unref();
}

const pidFile = cfg => join(cfg.home, 'sync.pid');
function watcherAlive(cfg) {
  try { const pid = Number(readFileSync(pidFile(cfg), 'utf8')); process.kill(pid, 0); return pid; } catch { return 0; }
}
export function ensureWatcher(cfg) {
  if (watcherAlive(cfg)) return false;
  spawn(process.execPath, [ENTRY, 'sync', '--watch'], { detached: true, stdio: 'ignore', windowsHide: true, env: process.env }).unref();
  return true;
}

export function cmdLaunch(args) {
  const cfg = loadConfig(); need(cfg);
  const rt = runtimeByName(cfg, args._[0]);
  if (isTerminalRuntime(rt)) return runTerminalRuntime(rt, { conversation: args.conversation });
  if (args.conversation) throw Error('--conversation is supported by Codex and Antigravity terminal runtimes.');
  if (!isClaude(rt)) {
    if (antigravityRunning(rt.userData)) { console.log(`${rt.name} is already running.`); return; }
    startApp(rt); console.log(`Started ${rt.name} (Antigravity).`); return;
  }
  const runtimes = allRuntimes(cfg).filter(isClaude);
  try { createSync({ cfg, log: logOf(cfg) }).syncOnce(); } catch { /* sync is best effort */ }
  ensureWatcher(cfg);
  const running = listClaudeProcesses().some(p => isMainProcess(p.cmd) && runtimeOf(p.cmd, runtimes)?.name === rt.name);
  if (running) { console.log(`${rt.name} is already running.`); return; }
  startApp(rt);
  console.log(`Started ${rt.name}.`);
}

export function cmdLogin(args) {
  const cfg = loadConfig(); need(cfg);
  const rt = runtimeByName(cfg, args._[0]);
  if (isTerminalRuntime(rt)) return runTerminalRuntime(rt, { login: true });
  if (rt.primary) throw new Error('The primary runtime signs in the normal way.');
  if (!isClaude(rt)) throw new Error('login is only for Claude runtimes. Antigravity: launch it and sign in inside its window.');
  const minutes = Number(args.minutes || 10);
  const exe = findClaudeExe();
  const log = join(cfg.home, rt.name, 'capture.log');
  spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', join(ROOT, 'scripts', 'capture-forward.ps1'),
    '-Profile', rt.userData, '-Exe', exe, '-Log', log, '-Minutes', String(minutes)], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  cmdLaunch({ _: [rt.name] });
  console.log(`Sign in inside the "${rt.name}" window now. The helper runs for ${minutes} minutes and forwards the sign-in link from the browser to it.`);
  console.log(`After the first sign-in: open the Code tab once, then close and reopen "${rt.name}" so it picks up the mirrored session list.`);
}

export async function cmdRuntimeHistory(args) {
  const cfg = loadConfig(); need(cfg);
  const rt = runtimeByName(cfg, args._[0]);
  if (!isTerminalRuntime(rt)) throw Error('Choose a terminal runtime.');
  if (rt.app === 'codex') {
    for (const id of sharedCodexHistory(rt)) console.log(id);
    return;
  }
  for (const { id, title } of await sharedAntigravityHistory(cfg, rt)) console.log(`${id}  ${title}`);
}

/** Claude Code sessions -> Antigravity conversations (agy CLI store + desktop app store). Needs Node 22.5+ (node:sqlite). */
export async function agyExport(cfg, { since = 0, dryRun = false, cli = false, log = console.log } = {}) {
  const { exportSessions, defaultStores } = await import('./antigravity.mjs');
  const { desktopSessions } = await import('./claude-sessions.mjs');
  const { continuationStateFile, initializeContinuations } = await import('./antigravity-continuations.mjs');
  const stateFile = join(cfg.home, 'agy-export.json');
  const mappingFile = continuationStateFile(cfg.home);
  const mapped = new Set(existsSync(mappingFile) ?
    Object.values(JSON.parse(readFileSync(mappingFile, 'utf8')).conversations).map(entry => entry.claudeId) : []);
  let state = {}; try { state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { /* first run */ }
  const sessions = []; const seen = new Set();
  for (const session of desktopSessions(cfg)) {
    if (seen.has(session.cliSessionId) || mapped.has(session.cliSessionId) ||
        session.priorCliSessionIds.some(id => mapped.has(id)) || (since && Date.now() - session.activity > since * 86400000)) continue;
    seen.add(session.cliSessionId);
    sessions.push(session);
  }
  const stores = defaultStores(process.env, { cli });
  const r = exportSessions({ stores, sessions, state, log, dryRun, maxHistoryBytes: 220 * 1024, maxMsgChars: 24_000 });
  if (!dryRun) {
    mkdirSync(cfg.home, { recursive: true }); writeFileSync(stateFile, JSON.stringify(state, null, 1));
    const desktop = stores.find(item => item.salt === 'conv/');
    if (desktop && (r.exported || r.skipped) && !existsSync(mappingFile)) initializeContinuations(cfg, desktop.dir);
  }
  return r;
}

export async function cmdAgyExport(args) {
  const cfg = loadConfig(); need(cfg);
  const r = await agyExport(cfg, { since: Number(args.since || 0), dryRun: !!args['dry-run'], cli: !!args.cli });
  console.log(`Antigravity export: ${r.exported} ${args['dry-run'] ? 'eligible' : 'written'}, ${r.skipped} unchanged, ${r.missing} without transcript, ${r.keptAntigravityEdits} existing copies kept, ${r.deferredSourceSwitch} source switches deferred.`);
}

export async function cmdAgyLive(args) {
  const cfg = loadConfig(); need(cfg);
  const { geminiDir } = await import('./antigravity.mjs');
  const { codexStateFile, continuationStateFile, initializeContinuations, syncContinuations } = await import('./antigravity-continuations.mjs');
  const { syncConversationGroups } = await import('./conversation-groups.mjs');
  const store = join(geminiDir(), 'antigravity');
  const notices = new Map();
  const options = { codex: !!args.codex, groups: !!args.groups };
  if (options.codex && !existsSync(codexStateFile(cfg.home))) throw Error('Pair a Codex rollout with agy-codex-pair first.');
  if (!options.codex && !options.groups) initializeContinuations(cfg, store);
  const sync = log => {
    if ((!options.codex && !options.groups) || existsSync(continuationStateFile(cfg.home))) syncContinuations(cfg, store, log, notices);
    if (options.codex) syncContinuations(cfg, store, log, notices, process.env, options);
    if (options.groups) syncConversationGroups(cfg, store, log, (name, error) => {
      if (notices.get(name) === error.message) return;
      notices.set(name, error.message);
      log(`Deferred ${name}: ${error.message.split('\n')[0]}`);
    });
  };
  if (!args.watch) return sync(console.log);
  const log = fileLogger(join(cfg.home, options.codex ? 'agy-codex-live.log' : 'agy-live.log'), cfg.logMaxBytes);
  const parent = process.ppid;
  let lastError;
  const tick = async () => {
    try { process.kill(parent, 0); }
    catch { log('Antigravity live sync stopped because its launcher exited.'); return; }
    try {
      sync(log);
      lastError = undefined;
    }
    catch (e) {
      if (lastError !== e.message) log(e.message);
      lastError = e.message;
    }
    setTimeout(tick, lastError ? 20000 : 8000);
  };
  log(options.codex ? 'Codex ↔ Antigravity sync started. Each write waits for the destination app to exit.' :
    'Conversation sync started. Claude → Antigravity waits for full exit.');
  await tick();
}

export async function cmdSyncGroup(args) {
  const cfg = loadConfig(); need(cfg);
  const { geminiDir } = await import('./antigravity.mjs');
  const { createSyncGroup } = await import('./conversation-groups.mjs');
  const platforms = createSyncGroup(cfg, join(geminiDir(), 'antigravity'), args._[0],
    { claude: args.claude, antigravity: args.antigravity, codex: args.codex });
  console.log(`Group ${args._[0]}: ${platforms.join(', ')}.`);
}

export async function cmdAgyCodexPair(args) {
  const [id, rollout] = args._;
  if (!id || !rollout) throw Error('Usage: multi-claude agy-codex-pair <antigravity-id> <rollout.jsonl>');
  const cfg = loadConfig(); need(cfg);
  const { geminiDir } = await import('./antigravity.mjs');
  const { pairCodexContinuation } = await import('./antigravity-continuations.mjs');
  const thread = pairCodexContinuation(cfg, join(geminiDir(), 'antigravity'), id, rollout);
  console.log(`Paired Antigravity ${id} with Codex ${thread}. New completed text will be synced.`);
}

export function cmdSync(args) {
  const cfg = loadConfig(); need(cfg);
  const runtimes = allRuntimes(cfg).filter(isClaude); const log = logOf(cfg);
  const recycle = (name, id) => endResumeProcesses(name, id, runtimes);
  if (args.watch) {
    if (watcherAlive(cfg)) { console.log('A sync watcher is already running.'); return; }
    writeFileSync(pidFile(cfg), String(process.pid));
    process.on('exit', () => { try { unlinkSync(pidFile(cfg)); } catch { /* ignore */ } });
    runWatch({ cfg, log, recycle, shouldExit: () => !extraRuntimeRunning(runtimes) });
    return;
  }
  const n = createSync({ cfg, log, recycle }).syncOnce();
  console.log(`synced ${n} file(s)`);
}

export function cmdStatus() {
  const cfg = loadConfig(); need(cfg);
  const runtimes = allRuntimes(cfg).filter(isClaude); const procs = listClaudeProcesses();
  for (const r of allRuntimes(cfg).filter(r => !isClaude(r))) {
    if (isTerminalRuntime(r)) console.log(`${r.name.padEnd(12)} ${appTitle(r)} CLI  shared history: ${r.history}`);
    else console.log(`${r.name.padEnd(12)} app:${antigravityRunning(r.userData) ? 'running' : 'stopped'}  (Antigravity desktop)`);
  }
  for (const r of runtimes) {
    const mine = procs.filter(p => runtimeOf(p.cmd, runtimes)?.name === r.name);
    const main = mine.some(p => isMainProcess(p.cmd)); const convs = mine.filter(p => /stream-json/.test(p.cmd)).length;
    const sides = discoverSides(cfg).filter(s => s.runtime === r.name);
    const files = sides.reduce((n, s) => n + readdirSync(s.dir).filter(f => /^local_.*\.json$/.test(f)).length, 0);
    console.log(`${r.name.padEnd(12)} app:${main ? 'running' : 'stopped'}  conversation processes:${convs}  session dirs:${sides.length}  session files:${files}`);
  }
  const du = d => { let n = 0; const w = p => { let es; try { es = readdirSync(p, { withFileTypes: true }); } catch { return; } for (const e of es) { const q = join(p, e.name); if (e.isDirectory()) w(q); else { try { n += statSync(q).size; } catch { /* ignore */ } } } }; w(d); return (n / 1048576).toFixed(1) + ' MB'; };
  console.log(`disk: undo ${du(join(cfg.home, 'sync-undo'))} (cap ${cfg.undoMaxMB} MB), trash ${du(join(cfg.home, 'sync-trash'))} (cap ${cfg.trashMaxMB} MB)`);
  console.log(`sync watcher: ${watcherAlive(cfg) ? 'running (pid ' + watcherAlive(cfg) + ')' : 'not running'}`);
}

export function cmdDoctor() {
  const ok = (c, m) => console.log(`${c ? 'OK  ' : 'FAIL'} ${m}`);
  ok(process.platform === 'win32', `platform ${process.platform} (Windows required)`);
  ok(Number(process.versions.node.split('.')[0]) >= 20, `node ${process.versions.node}`);
  let exe = null; try { exe = findClaudeExe(); } catch { /* reported below */ }
  ok(!!exe, `Claude desktop installed${exe ? ': ' + exe : ''}`);
  let agy = null; try { agy = findAntigravityExe(); } catch { /* optional */ }
  console.log(`INFO Antigravity ${agy ? 'installed: ' + agy : 'not installed (optional)'}`);
  const cfg = loadConfig(); ok(existsSync(configPath(cfg.home)), `config ${configPath(cfg.home)}`);
  for (const r of allRuntimes(cfg)) {
    if (!isClaude(r)) { ok(existsSync(r.userData), `${r.name}: ${appTitle(r)} profile ${r.userData}`); continue; }
    ok(existsSync(r.userData), `${r.name}: userData ${r.userData}`);
    ok(discoverSides(cfg).some(s => s.runtime === r.name), `${r.name}: has a claude-code-sessions\\<account>\\<org> folder (appears after the first Code use)`);
  }
}
