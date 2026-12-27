import { expect, it } from 'vitest';

import { patternIssue } from '@haipham22/browser-ext-agent-shared';

import { DEFAULT_SECRET_CONFIG } from '../src/secret-config.js';

const hidden = (text: string): boolean => DEFAULT_SECRET_CONFIG.sensitivePatterns.some((p) => new RegExp(p).test(text));
const run = 'Ab3dEf6hIj9lMn2pQr5tUv8x';

it('the default patterns are usable by the extension', () => {
  expect(DEFAULT_SECRET_CONFIG.sensitivePatterns.map(patternIssue).filter(Boolean)).toEqual([]);
});

it('keys are hidden', () => {
  for (const key of [`sk-${run}`, `sk-proj-${run}-_x`, `sk-ant-api03-${run}-${run}`, `sk-or-v1-${run}`])
    for (const text of [
      key,
      `a ${key} b`,
      `key=${key}`,
      `x-${key}`,
      `%c${key} color:red`,
      `Khoá${key}`,
      key.replace('sk-', 'sk- '),
    ])
      expect(hidden(text), text).toBe(true);
  const aws = `AK${'IA'}Q3ZK7M2XW9P4LT5B`;
  for (const text of [aws, `${aws}body{font:16px}`, `Khoá${aws}Sao chép`, `ID${aws}`, `AK${'IA'}IOSFODNN7EXAMPLE`])
    expect(hidden(text), text).toBe(true);
});

it('keys whose dashes leave no long run are hidden too', () => {
  for (const rest of [
    'ant-api03-bJGfvrtuJrpSfL_vFdYNw-E5jZBW3X2xBv',
    'Kd-x7Rq_pLw-9TzVb-mNc4Yh-sJ2f',
    'or-v1-abcdef-abcdef-abcdef',
  ])
    expect(hidden(`a sk-${rest} b`), rest).toBe(true);
});

it('keys split over two console arguments are hidden', () => {
  for (const head of ['sk-', 'sk-ant-api03-', 'sk-proj-']) expect(hidden(`${head} ${run}`), head).toBe(true);
});

it('ordinary hyphenated names are not', () => {
  for (const text of [
    'desk-Lamp-LED-E27-5W-USB-C-Trang',
    'desk-SSD-M2NVMe-1TB-Samsung-980',
    'disk-Samsung-T7Shield-2TB-USB3',
    'ask-ChatGPT4o-for-recipes-and-more',
    'risk-Q4FY2026-assessment-final-draft',
    'a desk- or table-lamp',
    'task-507f1f77bcf86cd799439011',
    'Task-20261228T061316Z',
    'disk-WDC_WD40EFAX_68JH4N1',
    'flask-SQLAlchemy2MigrationGuide',
    'disk- pvc_data_postgres_primary_0',
    'sk-Telecom-Galaxy-A55-Chinh-Hang-128GB',
    'sk-proj-management-tool-2026',
    'sk-admin-guide-for-new-users-2026',
    'risk-assessment-and-management-policy',
    'task-force-planning-committee-2026',
    'desk-lamp-adjustable-with-usb-charging-port',
    'sk-ao-khoac-nam-mua-dong-2026',
    'sk-telecom-galaxy-a55-chinh-hang-128gb',
    'NAKIAMURAELECTRONICS2026',
  ])
    expect(hidden(text), text).toBe(false);
});

it('a hostile page text cannot make them slow', () => {
  const t = performance.now();
  for (const text of ['sk-'.repeat(33_000), `sk-${'a'.repeat(100_000)}`, `sk-${'a-'.repeat(50_000)}`]) hidden(text);
  expect(performance.now() - t).toBeLessThan(1000);
});
