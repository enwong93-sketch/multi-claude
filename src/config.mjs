// Configuration: one JSON file in the "home" folder. Nothing outside it is ever deleted by this tool.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const DEFAULTS = Object.freeze({
  busyWindowMs: 180000,      // a runtime whose session file changed this recently is considered busy: its stale process is not ended yet
  recycleCooldownMs: 600000, // never end the same conversation's process on the same runtime twice within this time
  syncIntervalMs: 20000,
  recycle: false,            // opt-in: end stale per-conversation processes in the other runtimes (see README, "How context is kept in sync")
  deleteConfirmMs: 1500,     // wait before trusting that a file was really deleted (a runtime may be mid atomic-rename)
  deleteGuard: 3,            // more files than this vanishing at once is not treated as a deletion
  // Disk limits. Nothing this tool writes grows without bound.
  undoKeepDays: 1,           // overwritten copies (<home>/sync-undo) older than this are deleted
  undoKeepPerFile: 3,        // ...and only the newest N copies per conversation and runtime are kept
  undoMaxMB: 100,            // ...and the whole folder is capped (oldest copies go first)
  trashKeepDays: 14,         // conversations deleted in one runtime stay recoverable in <home>/sync-trash this long
  trashMaxMB: 50,
  logMaxBytes: 1048576,      // sync.log rotates to sync.log.old at this size
  pruneIntervalMs: 600000,   // housekeeping runs at most this often
});

export function homeDir(env = process.env) {
  return resolve(env.MULTI_CLAUDE_HOME || join(env.USERPROFILE || env.HOME || '.', 'MultiClaude'));
}
export const configPath = home => join(home, 'multi-claude.json');

export function defaultPrimaryUserData(env = process.env) {
  return join(env.APPDATA || join(env.USERPROFILE || '.', 'AppData', 'Roaming'), 'Claude');
}

export function loadConfig(home = homeDir()) {
  const file = configPath(home);
  if (!existsSync(file)) return { home, primary: { name: 'A', userData: defaultPrimaryUserData() }, runtimes: [], ...DEFAULTS };
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  return { home, ...DEFAULTS, ...raw, primary: { name: 'A', userData: defaultPrimaryUserData(), ...(raw.primary || {}) }, runtimes: raw.runtimes || [] };
}

export function saveConfig(cfg) {
  mkdirSync(cfg.home, { recursive: true });
  const { home, ...rest } = cfg;
  writeFileSync(configPath(home), JSON.stringify(rest, null, 2) + '\n');
}

const NAME = /^[A-Za-z0-9_-]{1,24}$/;
export function validateName(name) {
  if (!NAME.test(name || '')) throw new Error(`Invalid runtime name "${name}" (letters, digits, - and _ only, max 24).`);
}

/** All runtimes including the primary, each with its userData directory. */
export function allRuntimes(cfg) {
  return [{ name: cfg.primary.name, userData: cfg.primary.userData, primary: true, app: 'claude' }, ...cfg.runtimes.map(r => ({ app: 'claude', ...r, userData: r.profile }))];
}

export const APPS = Object.freeze(['claude', 'antigravity', 'codex']);
export const isClaude = rt => (rt.app || 'claude') === 'claude';
export const isTerminalRuntime = rt => rt.app === 'codex' || (rt.app === 'antigravity' && rt.surface === 'cli');

export function addRuntime(cfg, name, profile, app = 'claude', { surface, history, exe } = {}) {
  validateName(name);
  if (!APPS.includes(app)) throw new Error(`Unknown app "${app}". Use one of: ${APPS.join(', ')}.`);
  if (surface && (app !== 'antigravity' || !['cli', 'desktop'].includes(surface))) {
    throw Error('Use --surface cli or --surface desktop with Antigravity.');
  }
  const terminal = isTerminalRuntime({ app, surface });
  if (!terminal && (history || exe)) throw Error('--history and --exe are only for terminal runtimes.');
  if (allRuntimes(cfg).some(r => r.name.toLowerCase() === name.toLowerCase())) throw new Error(`Runtime "${name}" already exists.`);
  const p = resolve(profile || join(cfg.home, name, 'profile'));
  if (allRuntimes(cfg).some(r => resolve(r.userData).toLowerCase() === p.toLowerCase())) throw new Error(`Profile folder ${p} is already used by another runtime.`);
  const current = cfg.runtimes.find(rt => rt.app === app && isTerminalRuntime(rt));
  const shared = terminal ? resolve(history || current?.history || join(cfg.home, 'shared', app)) : null;
  if (current && resolve(current.history).toLowerCase() !== shared.toLowerCase()) throw Error(`All ${app} runtimes must use the same history folder.`);
  const rt = { name, profile: p, color: pickColor(cfg.runtimes.length), ...(app === 'claude' ? {} : { app }),
    ...(surface ? { surface } : {}), ...(shared ? { history: shared } : {}), ...(exe ? { exe: resolve(exe) } : {}) };
  cfg.runtimes.push(rt);
  return rt;
}

const COLORS = ['#2e8b57', '#c0392b', '#2980b9', '#8e44ad', '#d35400', '#16a085', '#7f8c8d', '#b7950b'];
function pickColor(i) { return COLORS[i % COLORS.length]; }
