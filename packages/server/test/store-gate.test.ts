import { describe, expect, it } from 'vitest';

// @ts-expect-error — plain .mjs script, no types
import { judgeStorecheck, scanManifest, scanSource } from '../../../scripts/check-store-bundle.mjs';

type Finding = { rule: string };
const rules = (f: Finding[]) => f.map((x) => x.rule);

describe('R18 store gate', () => {
  it('flags code-generation sinks, incl. the minified zod alias that shipped before D67', () => {
    const zodOld = 'try{let e=Function;return new e(""),!0}catch{return!1}';
    expect(rules(scanSource('content.js', zodOld))).toContain('function-alias');
    expect(rules(scanSource('a.js', 'const x = eval("1")'))).toEqual(['eval']);
    expect(rules(scanSource('a.js', 'new Function("return 1")'))).toEqual(['new-function']);
    expect(rules(scanSource('a.js', 'setTimeout("go()", 1)'))).toEqual(['string-timer']);
    expect(rules(scanSource('a.js', 'importScripts("x.js")'))).toEqual(['import-scripts']);
  });

  it('flags remote code and unknown hosts; allows json-schema ids, localhost and method names', () => {
    expect(rules(scanSource('a.js', 'await import("https://cdn.example/x.js")'))).toEqual(['remote-import', 'remote-host:cdn.example']);
    expect(rules(scanSource('p.html', '<script src="https://cdn.example/x.js"></script>'))).toEqual(['remote-script-tag']);
    expect(scanSource('a.js', '$schema:"https://json-schema.org/draft/2020-12/schema", u="ws://localhost:8765", browser.eval(x), Runtime.evaluate')).toEqual([]);
    expect(scanSource('p.html', '<script type="module" src="popup.js"></script>')).toEqual([]);
  });

  it('manifest CSP and storecheck verdicts', () => {
    expect(rules(scanManifest({ content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval'" } }))).toEqual(['csp-unsafe-eval']);
    expect(scanManifest({})).toEqual([]);
    const v = judgeStorecheck({
      findings: [
        { severity: 'warning', ruleId: 'code/minified-without-source', file: 'content.js', line: 1, rejectionCodes: ['Red Titanium'] },
        { severity: 'warning', ruleId: 'permissions/high-risk-permissions', file: 'manifest.json', rejectionCodes: ['Purple Potassium'] },
        { severity: 'error', ruleId: 'privacy/remote-code-execution', file: 'x.js', line: 3 },
      ],
      ruleErrors: ['csp/unsafe-eval crashed'],
    });
    expect(v.blocking).toHaveLength(3);
    expect(v.notes).toEqual(['warning manifest.json: permissions/high-risk-permissions']);
  });
});
