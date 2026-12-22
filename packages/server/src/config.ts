import { delimiter } from 'node:path';
import { parseArgs } from 'node:util';

import { ExtAgentError } from '@haipham22/browser-ext-agent-shared';

import { resolveAutoToken, type AutoToken } from './token-store.js';

export interface ServerConfig {
  port: number;
  host: string;
  extToken?: string;
  cdpUrl?: string;
  /** serve MCP over streamable HTTP at /mcp on the WS port, no stdio (D31) */
  http: boolean;
  /** set when the token came from the auto token file */
  autoToken?: AutoToken;
  /**
   * Folders browser_attach_files may read (D52). Non-empty = allowlist mode
   * (D52 semantics, session-independent). Empty = per-session staging inbox
   * under the tmpdir (D53).
   */
  attachDirs: string[];
  /** register browser_script, which runs agent JS in a `node --permission` child (D74/D75) */
  sandbox: boolean;
  help?: boolean;
}

export const HELP_TEXT = `browser-ext-agent — MCP server bridging AI agents to your real Chrome browser

Usage:
  browser-ext-agent [options]

Options:
  -p, --port <n>          WebSocket/HTTP port (default: 8765, env: PORT)
  -H, --host <addr>       Bind address (default: localhost, env: HOST)
  -t, --token [val]       Shared auth token, off by default. Bare --token = auto (generated once, saved,
                          reused); --token <value> = custom (env: EXT_TOKEN)
      --http              Serve MCP over streamable HTTP at /mcp instead of stdio (env: MCP_HTTP=1)
      --cdp <url>         Chrome DevTools fallback URL for browser_eval (env: CDP_URL)
      --attach-dir <dir>  Allowlisted folder for browser_attach_files (repeatable, env: ATTACH_DIRS)
      --sandbox           Enable browser_script (agent JS in a locked-down child process, Node >= 22.13)
  -h, --help              Show this help and exit

Environment:
  SECRET_CONFIG_PATH      Optional path to secret-config.json (blockedDomains, blockedSelectors, sensitivePatterns)
`;

const OPTIONS = {
  port: { type: 'string', short: 'p' },
  host: { type: 'string', short: 'H' },
  token: { type: 'string', short: 't' },
  cdp: { type: 'string' },
  http: { type: 'boolean' },
  sandbox: { type: 'boolean' },
  'attach-dir': { type: 'string', multiple: true },
  help: { type: 'boolean', short: 'h' },
} as const;

const OPTION_ARGS = new Set(
  Object.entries(OPTIONS).flatMap(([name, o]) => ['--' + name, ...('short' in o ? ['-' + o.short] : [])]),
);

/**
 * `--token` with no value means `--token auto`; parseArgs needs a value for
 * string options. Only a known option counts as "no value", since a real token
 * may itself start with '-'.
 */
export function normalizeArgs(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--token=') {
      out.push('--token=auto');
      continue;
    }
    out.push(a);
    if (a === '--token' || a === '-t') {
      const next = args[i + 1];
      if (next === undefined || OPTION_ARGS.has(next.split('=')[0]!)) out.push('auto');
    }
  }
  return out;
}

/**
 * Config: CLI flag wins over env (D12/D13). Default localhost:8765.
 * Token is off unless asked for (D59): bare `--token` / `auto` = generated
 * once, persisted, reused (D31); any other value is used as-is. Token, host
 * and transport are independent — no combination is refused.
 */
export function loadConfig(
  argv: string[] = process.argv,
  opts: { tokenFile?: string } = {},
): ServerConfig {
  let values: ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];
  try {
    ({ values } = parseArgs({
      args: normalizeArgs(argv.slice(2)),
      options: OPTIONS,
      allowPositionals: false,
    }));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new ExtAgentError('INVALID_PARAMS', `${msg} (run with --help to see options)`);
  }

  if (values.help) {
    return { port: 8765, host: 'localhost', http: false, attachDirs: [], sandbox: false, help: true };
  }

  const port = Number(values.port ?? process.env.PORT ?? 8765);
  const host = values.host ?? process.env.HOST ?? 'localhost';
  const rawToken = values.token ?? process.env.EXT_TOKEN ?? '';
  const cdpUrl = values.cdp ?? process.env.CDP_URL;
  const attachDirs = (values['attach-dir'] ?? (process.env.ATTACH_DIRS ?? '').split(delimiter))
    .map((d) => d.trim())
    .filter(Boolean);
  const http = values.http === true || ['1', 'true'].includes((process.env.MCP_HTTP ?? '').toLowerCase());

  const sandbox = values.sandbox === true;
  // D75: the child's isolation is the permission model; refuse rather than run unsandboxed
  if (sandbox && !process.allowedNodeEnvironmentFlags.has('--permission')) {
    throw new ExtAgentError('INVALID_PARAMS', `--sandbox needs Node >= 22.13 (this is ${process.version})`);
  }

  if (!Number.isInteger(port) || port <= 0) {
    throw new ExtAgentError('INVALID_PARAMS', `bad port: ${port}`);
  }

  const token = rawToken.trim();
  if (!token || token === 'off') {
    return { port, host, extToken: undefined, cdpUrl, http, attachDirs, sandbox };
  }
  if (token === 'auto') {
    const autoToken = resolveAutoToken(opts.tokenFile);
    return { port, host, extToken: autoToken.token, cdpUrl, http, autoToken, attachDirs, sandbox };
  }
  return { port, host, extToken: token, cdpUrl, http, attachDirs, sandbox };
}
