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
  help?: boolean;
}

export const HELP_TEXT = `browser-ext-agent — MCP server bridging AI agents to your real Chrome browser

Usage:
  browser-ext-agent [options]

Options:
  -p, --port <n>          WebSocket/HTTP port (default: 8765, env: PORT)
  -H, --host <addr>       Bind address (default: localhost, env: HOST)
  -t, --token [val]       Shared auth token: auto (default), custom value, or off (localhost only, env: EXT_TOKEN)
      --http              Serve MCP over streamable HTTP at /mcp instead of stdio (env: MCP_HTTP=1)
      --cdp <url>         Chrome DevTools fallback URL for browser_eval (env: CDP_URL)
      --attach-dir <dir>  Allowlisted folder for browser_attach_files (repeatable, env: ATTACH_DIRS)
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

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Config: CLI flag wins over env (D12/D13). Default localhost:8765.
 * Token defaults to `auto` (D31): generated once, persisted, reused.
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
    return { port: 8765, host: 'localhost', http: false, attachDirs: [], help: true };
  }

  const port = Number(values.port ?? process.env.PORT ?? 8765);
  const host = values.host ?? process.env.HOST ?? 'localhost';
  const rawToken = values.token ?? process.env.EXT_TOKEN ?? '';
  const cdpUrl = values.cdp ?? process.env.CDP_URL;
  const attachDirs = (values['attach-dir'] ?? (process.env.ATTACH_DIRS ?? '').split(delimiter))
    .map((d) => d.trim())
    .filter(Boolean);
  const http = values.http === true || ['1', 'true'].includes((process.env.MCP_HTTP ?? '').toLowerCase());

  if (!Number.isInteger(port) || port <= 0) {
    throw new ExtAgentError('INVALID_PARAMS', `bad port: ${port}`);
  }

  const token = rawToken.trim() || 'auto';
  if (token === 'off') {
    // opting out of the token is only safe on a loopback bind (D13)
    if (!isLocalHost(host)) {
      throw new ExtAgentError('INVALID_PARAMS', `--token off is only allowed on localhost (host is ${host})`);
    }
    return { port, host, extToken: undefined, cdpUrl, http, attachDirs };
  }
  if (token === 'auto') {
    const autoToken = resolveAutoToken(opts.tokenFile);
    return { port, host, extToken: autoToken.token, cdpUrl, http, autoToken, attachDirs };
  }
  return { port, host, extToken: token, cdpUrl, http, attachDirs };
}
