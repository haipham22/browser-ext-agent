import { describe, expect, it } from 'vitest';

// @ts-expect-error — plain .mjs script, no types
import { applySanctioned, judgeStorecheck, scanManifest, scanSource } from '../../../scripts/check-store-bundle.mjs';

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
    expect(rules(scanSource('a.js', 'await import("https://cdn.example/x.js")'))).toEqual([
      'remote-import',
      'remote-host:cdn.example',
    ]);
    expect(rules(scanSource('p.html', '<script src="https://cdn.example/x.js"></script>'))).toEqual([
      'remote-script-tag',
    ]);
    expect(
      scanSource(
        'a.js',
        '$schema:"https://json-schema.org/draft/2020-12/schema", u="ws://localhost:8765", browser.eval(x), Runtime.evaluate',
      ),
    ).toEqual([]);
    expect(scanSource('p.html', '<script type="module" src="popup.js"></script>')).toEqual([]);
  });

  it('manifest CSP and storecheck verdicts', () => {
    expect(
      rules(scanManifest({ content_security_policy: { extension_pages: "script-src 'self' 'unsafe-eval'" } })),
    ).toEqual(['csp-unsafe-eval']);
    expect(scanManifest({})).toEqual([]);
    const v = judgeStorecheck({
      findings: [
        {
          severity: 'warning',
          ruleId: 'code/minified-without-source',
          file: 'content.js',
          line: 1,
          rejectionCodes: ['Red Titanium'],
        },
        {
          severity: 'warning',
          ruleId: 'permissions/high-risk-permissions',
          file: 'manifest.json',
          rejectionCodes: ['Purple Potassium'],
        },
        { severity: 'error', ruleId: 'privacy/remote-code-execution', file: 'x.js', line: 3 },
      ],
      ruleErrors: ['csp/unsafe-eval crashed'],
    });
    expect(v.blocking).toHaveLength(3);
    expect(v.notes).toEqual(['warning manifest.json: permissions/high-risk-permissions']);
  });

  it('D76: exactly one new Function in script-sandbox.js passes; a second sink or another file fails', () => {
    const sink = 'fn = new Function("browser", "log", code);';
    const one = applySanctioned(scanSource('script-sandbox.js', sink));
    expect(one.findings).toEqual([]);
    expect(one.notes[0]).toMatch(/sanctioned \(D76\) script-sandbox\.js:1 new-function/);
    expect(rules(applySanctioned(scanSource('script-sandbox.js', `${sink}\n${sink}`)).findings)).toEqual([
      'new-function',
      'new-function',
    ]);
    expect(rules(applySanctioned(scanSource('service-worker.js', sink)).findings)).toEqual(['new-function']);
    // eval in the sandbox file is never sanctioned
    expect(
      rules(
        applySanctioned([...scanSource('script-sandbox.js', sink), ...scanSource('script-sandbox.js', 'eval("1")')])
          .findings,
      ),
    ).toEqual(['eval']);
  });

  it('D76: the sandbox CSP may allow eval only while it blocks every request', () => {
    const ok =
      "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-eval'; worker-src blob:; connect-src 'none'";
    expect(scanManifest({ content_security_policy: { extension_pages: "script-src 'self'", sandbox: ok } })).toEqual(
      [],
    );
    expect(
      rules(
        scanManifest({
          content_security_policy: { sandbox: "sandbox allow-scripts; script-src 'self' 'unsafe-eval'" },
        }),
      ),
    ).toEqual(['csp-sandbox-network']);
    expect(
      rules(scanManifest({ content_security_policy: { sandbox: ok.replace("connect-src 'none'", 'connect-src *') } })),
    ).toEqual(['csp-sandbox-network']);
    expect(
      rules(scanManifest({ content_security_policy: { sandbox: ok.replace("'self'", "'self' https://cdn.example") } })),
    ).toEqual(['csp-remote-script']);
    const v = judgeStorecheck({
      findings: [{ severity: 'error', ruleId: 'privacy/remote-code-execution', file: 'script-sandbox.js', line: 75 }],
    });
    expect(v.blocking).toEqual([]);
    expect(v.notes[0]).toMatch(/sanctioned/);
  });
});
