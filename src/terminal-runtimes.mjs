import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';

function within(parent, child) {
  const part = relative(parent, child);
  return part === '' || (!isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep));
}

function linkDirectory(directory, target) {
  let existing;
  try { existing = lstatSync(directory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (existing) {
    if (existing.isSymbolicLink() && realpathSync(directory) === realpathSync(target)) return;
    throw Error(`Cannot share ${directory}; it already contains local state or points elsewhere.`);
  }
  symlinkSync(target, directory, 'junction');
}

export function runtimeHistoryDirs(rt) {
  return rt.app === 'codex' ? ['sessions', 'archived_sessions'] : ['conversations', 'brain', 'annotations', 'chapter_titles'];
}

export function prepareTerminalRuntime(rt) {
  const profile = resolve(rt.userData ?? rt.profile);
  const history = resolve(rt.history);
  if (within(profile, history) || within(history, profile)) throw Error('Choose separate runtime and history folders.');
  mkdirSync(profile, { recursive: true });
  mkdirSync(history, { recursive: true });
  if (within(realpathSync(profile), realpathSync(history)) || within(realpathSync(history), realpathSync(profile))) {
    throw Error('Choose separate runtime and history folders.');
  }
  const dir = rt.app === 'codex' ? profile : join(profile, '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
  for (const name of runtimeHistoryDirs(rt)) {
    const target = join(history, name);
    mkdirSync(target, { recursive: true });
    linkDirectory(join(dir, name), target);
  }
  return { profile, history, dir };
}

export function terminalRuntimeInvocation(rt, paths, { login = false, conversation, env = process.env } = {}) {
  if (conversation !== undefined && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(conversation)) {
    throw Error('Use a conversation UUID to resume.');
  }
  if (login && conversation) throw Error('Choose either sign-in or resuming a conversation.');
  if (rt.app === 'codex') {
    const child = { ...env, CODEX_HOME: paths.profile, CODEX_SQLITE_HOME: paths.history };
    for (const key of ['CODEX_API_KEY', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_ACCESS_TOKEN']) delete child[key];
    const args = ['-c', 'cli_auth_credentials_store="file"', '-c', 'sqlite_home=' + JSON.stringify(paths.history)];
    if (login) args.push('login');
    else if (conversation) args.push('resume', conversation);
    return { args, env: child };
  }
  const child = { ...env, USERPROFILE: paths.profile };
  for (const key of ['ANTIGRAVITY_GEMINI_DIR', 'ANTIGRAVITY_APP_DATA_DIR', 'ANTIGRAVITY_CREDENTIAL_SCOPE',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'AGY_ADC_AUTH']) delete child[key];
  return { args: conversation ? ['--conversation', conversation] : [], env: child };
}

export function findTerminalExe(rt) {
  if (rt.exe) {
    if (!/\.exe$/i.test(basename(rt.exe)) || !existsSync(rt.exe)) throw Error(`Native executable not found: ${rt.exe}`);
    return rt.exe;
  }
  const name = rt.app === 'codex' ? 'codex.exe' : 'agy.exe';
  try {
    const path = execFileSync('where.exe', [name], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).find(xs => xs && existsSync(xs));
    if (path) return path;
  } catch { /* optional installation */ }
  if (rt.app === 'codex') {
    const ps = "(Get-AppxPackage -Name OpenAI.Codex | Sort-Object Version -Descending | Select-Object -First 1).InstallLocation";
    try {
      const root = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true }).trim();
      const path = root && join(root, 'app', 'resources', 'codex.exe');
      if (path && existsSync(path)) return path;
    } catch { /* optional installation */ }
  }
  throw Error(`Install ${name} or use --exe with its native executable path when adding the runtime.`);
}

export function runTerminalRuntime(rt, options) {
  const exe = findTerminalExe(rt);
  const paths = prepareTerminalRuntime(rt);
  const launch = terminalRuntimeInvocation(rt, paths, options);
  const child = spawnSync(exe, launch.args, { env: launch.env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exitCode = child.status ?? 1;
}

export function sharedCodexHistory(runtime) {
  const threads = new Set();
  function scan(dir, depth) {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && depth > 0) scan(join(dir, entry.name), depth - 1);
      if (!entry.isFile()) continue;
      const match = /^rollout-.*-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\.jsonl$/i.exec(entry.name);
      if (match) threads.add(match[1]);
    }
  }
  scan(join(runtime.history, 'sessions'), 3);
  return [...threads];
}

export async function sharedAntigravityHistory(cfg, runtime) {
  const { DatabaseSync } = await import('node:sqlite');
  const shared = join(runtime.history, 'conversations');
  if (!existsSync(shared)) return [];
  const titles = new Map();
  const indexes = cfg.runtimes.filter(rt => rt.app === 'antigravity' && rt.surface === 'cli')
    .map(rt => join(rt.profile, '.gemini', 'antigravity-cli', 'conversation_summaries.db'));
  for (const file of [join(runtime.history, 'conversation_summaries.db'), ...indexes]) {
    if (!existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
    try {
      const rows = db.prepare('select conversation_id, title from conversation_summaries').all();
      for (const row of rows) if (row.title) titles.set(row.conversation_id, row.title);
    } finally { db.close(); }
  }
  return readdirSync(shared).filter(name => /^[\da-f-]{36}\.db$/i.test(name)).map(name => {
    const id = name.slice(0, -3);
    return { id, title: titles.get(id) ?? '' };
  });
}
