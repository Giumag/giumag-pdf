import { test, expect } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));

async function filesIn(directory, extension, optional = false) {
  async function walk(relative) {
    const entries = await readdir(join(dist, relative), { withFileTypes: true });
    const nested = await Promise.all(entries.map(entry => {
      const path = relative + '/' + entry.name;
      if (entry.isDirectory()) return walk(path);
      return entry.isFile() && extension.test(entry.name) ? [path] : [];
    }));
    return nested.flat();
  }
  try {
    return (await walk(directory)).sort();
  } catch (error) {
    if (optional && error.code === 'ENOENT') return [];
    throw error;
  }
}

test.use({ serviceWorkers: 'allow' });

test('PWA caches local fonts and PDF.js auxiliary assets before first offline tool use', async ({page, context}) => {
  test.setTimeout(120_000);
  const groups = await Promise.all([
    filesIn('assets', /\.(woff2?|ttf|otf)$/i),
    filesIn('pdfjs/cmaps', /\.bcmap$/i),
    filesIn('pdfjs/standard_fonts', /\.(pfb|ttf|otf)$/i),
    filesIn('pdfjs/iccs', /\.(icc|icm)$/i, true),
  ]);
  for (const files of groups.slice(0, 3)) expect(files.length).toBeGreaterThan(0);

  await page.goto('/');
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated', undefined, {timeout: 60_000});
  const cached = await page.evaluate(async () => {
    const keys = await caches.keys();
    const requests = await Promise.all(keys.map(async key => (await caches.open(key)).keys()));
    return requests.flat().map(request => decodeURIComponent(new URL(request.url).pathname));
  });
  const missing = groups.flat().filter(path => !cached.includes('/' + path));
  expect(missing, 'Local runtime assets missing from offline cache').toEqual([]);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', {name:/Lavora con i PDF/})).toBeVisible();

  for (const files of groups) {
    if (!files.length) continue;
    const path = files[0];
    const expected = createHash('sha256').update(await readFile(join(dist, path))).digest('hex');
    const actual = await page.evaluate(async path => {
      const response = await fetch('/' + path);
      if (!response.ok) throw new Error('Offline asset unavailable: ' + path);
      const digest = await crypto.subtle.digest('SHA-256', await response.arrayBuffer());
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    }, path);
    expect(actual, path).toBe(expected);
  }
});
