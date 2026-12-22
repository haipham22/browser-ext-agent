import { readFileSync } from 'node:fs';

import {
  secretConfigSchema,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';
import { log } from './log.js';

export const DEFAULT_SECRET_CONFIG: SecretConfig = {
  blockedDomains: [],
  blockedSelectors: [],
  sensitivePatterns: [
    // common tokens: OpenAI/Anthropic-style sk-, Bearer, AWS, Google API, JWT
    'sk-[A-Za-z0-9_-]{20,}',
    String.raw`Bearer\s+[A-Za-z0-9._-]{15,}`,
    'AKIA[0-9A-Z]{16}',
    'AIza[A-Za-z0-9_-]{35}',
    String.raw`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
  ],
};

/** Load secret-config.json if present; otherwise use defaults (never crash). */
export function loadSecretConfig(path?: string): SecretConfig {
  if (!path) return DEFAULT_SECRET_CONFIG;
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const user = secretConfigSchema.parse(raw);
    return {
      blockedDomains: [...DEFAULT_SECRET_CONFIG.blockedDomains, ...user.blockedDomains],
      blockedSelectors: [...DEFAULT_SECRET_CONFIG.blockedSelectors, ...user.blockedSelectors],
      sensitivePatterns: [...DEFAULT_SECRET_CONFIG.sensitivePatterns, ...user.sensitivePatterns],
    };
  } catch (e) {
    // invalid config -> fall back to defaults and warn clearly instead of failing silently
    log.warn('secret-config load failed, using defaults', { error: e instanceof Error ? e.message : String(e) });
    return DEFAULT_SECRET_CONFIG;
  }
}
