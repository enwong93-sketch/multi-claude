#!/usr/bin/env node
import * as c from '../src/commands.mjs';

const HELP = `multi-claude - several Claude desktop runtimes with synced Claude Code sessions (Windows)

  multi-claude init [--primary-name A] [--primary-data <folder>]   create the config (home: %MULTI_CLAUDE_HOME% or ~/MultiClaude)
  multi-claude add <name> [--app claude|codex|antigravity] [--surface cli] [--profile <folder>] [--history <folder>] [--exe <path>]
  multi-claude login <name> [--minutes 10]                         open the runtime and forward the browser sign-in link to it
  multi-claude launch <name> [--conversation <uuid>]                launch a runtime or resume a terminal conversation
  multi-claude history <name>                                     list shared terminal conversation IDs
  multi-claude sync [--once|--watch]                               one sync pass (default) or the background watcher
  multi-claude agy-export [--since <days>] [--dry-run] [--cli]     export native history while Antigravity is closed
  multi-claude agy-live [--watch] [--groups]                     sync mapped conversations and optional platform groups
  multi-claude sync-group <name> [--claude <id>] [--antigravity <id>] [--codex <rollout.jsonl>]
  multi-claude agy-codex-pair <antigravity-id> <rollout.jsonl>      opt in to a Codex and Antigravity pair
  multi-claude shortcuts [name]                                    (re)create desktop shortcuts and icons
  multi-claude list | status | doctor
  multi-claude remove <name>                                       forget a runtime (never deletes its data)
`;

function parse(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) { const k = t.slice(2); const v = argv[i + 1]; if (v === undefined || v.startsWith('--')) a[k] = true; else { a[k] = v; i++; } } else a._.push(t);
  }
  return a;
}

const [cmd, ...rest] = process.argv.slice(2);
const args = parse(rest);
const table = { init: c.cmdInit, add: c.cmdAdd, remove: c.cmdRemove, list: c.cmdList, launch: c.cmdLaunch, login: c.cmdLogin, history: c.cmdRuntimeHistory, sync: c.cmdSync, shortcuts: c.cmdShortcuts, 'agy-export': c.cmdAgyExport, 'agy-live': c.cmdAgyLive, 'agy-codex-pair': c.cmdAgyCodexPair, 'sync-group': c.cmdSyncGroup, status: c.cmdStatus, doctor: c.cmdDoctor };
if (!cmd || !table[cmd]) { console.log(HELP); process.exit(cmd ? 1 : 0); }
try { await table[cmd](args); } catch (e) { console.error(`multi-claude: ${e.message}`); process.exit(1); }
