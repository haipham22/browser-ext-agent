import { readFileSync } from 'node:fs';

import {
  parseDomainRule,
  patternIssue,
  secretConfigSchema,
  type SecretConfig,
} from '@haipham22/browser-ext-agent-shared';

export const DEFAULT_SECRET_CONFIG: SecretConfig = {
  blockedDomains: [],
  blockedSelectors: [],
  sensitivePatterns: [
    // common tokens: OpenAI/Anthropic-style sk-, Bearer, AWS, Google API, JWT
    // a key has a long unbroken run, a digit in it unless very long; "desk-lamp-..." and "sk-ao-khoac-...-2026" do not;
    // the space is what console.log('sk-', rest) prints; task-<id>, disk-<model> and the like are words, not keys
    String.raw`(?<!\b([Aa]|[Dd][eiu]|[Rr]i|([Ff]l|[Mm]|[Tt]|[Ss]ubt)a))sk-(ant-api03-|proj-)? ?[A-Za-z0-9_-]{0,60}?((?=[A-Za-z_]{0,30}[0-9])[A-Za-z0-9_]{16}|[A-Za-z0-9_]{24})[A-Za-z0-9_-]*`,
    // a key may hold dashes that cut its runs short: a known prefix, or letters and digits mixed as no name has them
    'sk-(?:ant-[a-z]{3,10}[0-9]{2}|or-v1)- ?[A-Za-z0-9_-]{16,}',
    '(?<![A-Za-z])sk-(?=[A-Za-z0-9_-]{0,40}[a-z][A-Z0-9]{1,6}[a-z][A-Z]|[A-Za-z0-9_-]{0,40}[A-Z][a-z]{0,3}[0-9][A-Za-z])[A-Za-z0-9_-]{20,}',
    String.raw`Bearer\s+[A-Za-z0-9._-]{15,}`,
    // page text can glue a key to the words around it; inside a capitals-only name (NAKIAMURA...) it needs two digits
    '(?<![A-Z0-9])AKIA[0-9A-Z]{16}|AKIA(?=[A-Z]{0,14}[0-9][A-Z]{0,13}[0-9])[0-9A-Z]{16}',
    'AIza[A-Za-z0-9_-]{35}',
    String.raw`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
  ],
};

/**
 * The defaults plus the owner's secret-config.json. A named file that cannot be used throws: running on without the
 * owner's blocks showed a blocked site to the agent, with one WARN line nobody saw.
 */
export function loadSecretConfig(path?: string): SecretConfig {
  if (!path) return DEFAULT_SECRET_CONFIG;
  try {
    // strict here only: a misspelt `blockedDomain` started without the blocks, while a newer peer may add keys
    const user = secretConfigSchema.strict().parse(JSON.parse(readFileSync(path, 'utf8')));
    const rules = user.blockedDomains.filter((d) => d.trim()).map((raw) => ({ raw, rule: parseDomainRule(raw) }));
    const unusable = rules.filter((r) => !r.rule).map((r) => r.raw);
    if (unusable.length) throw new Error(`blockedDomains: not a host name: ${unusable.join(', ')}`);
    for (const p of user.sensitivePatterns) {
      const issue = patternIssue(p);
      if (issue) throw new Error(`sensitivePatterns: ${p.slice(0, 60)}: ${issue}`);
    }
    // the plain host: an extension before 0.6 compares the entry as it is written
    const hosts = rules.map(({ rule }) => rule!.host + (rule!.port ? `:${rule!.port}` : ''));
    return {
      blockedDomains: [...DEFAULT_SECRET_CONFIG.blockedDomains, ...hosts],
      blockedSelectors: [...DEFAULT_SECRET_CONFIG.blockedSelectors, ...user.blockedSelectors],
      sensitivePatterns: [...DEFAULT_SECRET_CONFIG.sensitivePatterns, ...user.sensitivePatterns],
    };
  } catch (e) {
    throw new Error(`SECRET_CONFIG_PATH ${path} cannot be used: ${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
    });
  }
}
