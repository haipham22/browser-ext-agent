import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

const read = (file: string) => readFileSync(new URL(`../../../docs/${file}`, import.meta.url), 'utf8');

// The Chrome Web Store listing points at /privacy-policy.html: a 404 there can get the extension taken down.
it('the privacy policy keeps its published addresses', () => {
  const frontMatter = read('privacy-policy.md').split('---')[1];
  expect(frontMatter).toMatch(/^permalink: \/privacy-policy\.html$/m);
  expect(frontMatter).toMatch(/^ {2}- \/privacy-policy\/$/m);
  expect(frontMatter).not.toMatch(/^published: false/m);
  const config = read('_config.yml');
  expect(config).toMatch(/^ {2}- jekyll-redirect-from$/m);
  expect(config).not.toMatch(/^exclude:/m);
  expect(read('index.html')).toContain('href="privacy-policy.html"');
  expect(read('_layouts/page.html')).toContain("'/privacy-policy.html'");
});
