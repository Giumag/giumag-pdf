import { test, expect } from '@playwright/test';
import { PDFDocument, degrees, rgb } from 'pdf-lib';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const password = 'Synthetic-QA-2026!';
const marker = 'PDF PROTECTION ROUNDTRIP';

async function fixture() {
  const doc = await PDFDocument.create();
  doc.setTitle(marker);
  doc.setAuthor('Synthetic test');
  const first = doc.addPage([360, 240]);
  const second = doc.addPage([240, 360]);
  second.setRotation(degrees(90));
  second.setCropBox(10, 20, 220, 320);
  first.drawText(marker, { x: 25, y: 180, size: 15 });
  second.drawRectangle({ x: 30, y: 40, width: 100, height: 150, color: rgb(.2, .5, .8) });
  second.drawText('SECOND PAGE', { x: 30, y: 220, size: 15 });
  const field = doc.getForm().createTextField('test-field');
  field.setText('FORM VALUE');
  field.addToPage(first, { x: 25, y: 50, width: 200, height: 25 });
  await doc.attach(Buffer.from('Synthetic attachment payload'), 'qa.txt', { mimeType: 'text/plain' });
  return Buffer.from(await doc.save());
}

async function setupOracle(page) {
  for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
    const path = fileURLToPath(import.meta.resolve('pdfjs-dist/build/' + file));
    await page.route('**/__protection-qa/' + file, route => route.fulfill({ path, contentType: 'text/javascript' }));
  }
}

async function inspect(page, bytes, password) {
  return page.evaluate(async ({ encoded, password }) => {
    const pdfjs = await import('/__protection-qa/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/__protection-qa/pdf.worker.min.mjs';
    const task = pdfjs.getDocument({
      data: Uint8Array.from(atob(encoded), c => c.charCodeAt(0)), password,
      cMapUrl: '/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/', iccUrl: '/pdfjs/iccs/',
      wasmUrl: '/pdfjs/wasm/', stopAtErrors: true,
    });
    try {
      let doc;
      try { doc = await task.promise; }
      catch (error) { return { error: error.name, code: error.code }; }
      const pages = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const sheet = await doc.getPage(i);
        const viewport = sheet.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
        await sheet.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' }).promise;
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
        const text = (await sheet.getTextContent()).items.map(item => item.str || '').join(' ');
        pages.push({ size: [viewport.width, viewport.height], rotation: sheet.rotate, text, hash });
        sheet.cleanup();
        canvas.width = canvas.height = 0;
      }
      const map = await doc.getAttachments();
      if (map !== null && !(map instanceof Map)) throw Error('Unexpected attachment API');
      const attachments = [];
      for (const [id, entry] of map ?? new Map()) {
        const payload = await doc.getAttachmentContent(id);
        attachments.push({ name: entry.rawFilename, content: new TextDecoder().decode(payload) });
      }
      const permissionSet = await doc.getPermissions();
      if (permissionSet !== null && !(permissionSet instanceof Set)) throw Error('Unexpected PDF.js permission API');
      const permissions = permissionSet === null ? null : Array.from(permissionSet);
      return { pages, attachments, permissions, flags: {
        print: pdfjs.PermissionFlag.PRINT, highPrint: pdfjs.PermissionFlag.PRINT_HIGH_QUALITY,
        modify: pdfjs.PermissionFlag.MODIFY_CONTENTS, copy: pdfjs.PermissionFlag.COPY,
      }};
    } finally { await task.destroy(); }
  }, { encoded: bytes.toString('base64'), password });
}

async function downloadPdf(page, button, filename) {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  expect(download.suggestedFilename()).toBe(filename);
  expect(await download.failure()).toBeNull();
  return readFile(await download.path());
}

for (const restricted of [false, true]) {
  test('protection AES-256 roundtrip and password recovery: ' + (restricted ? 'restricted' : 'default'), async ({ page }) => {
    test.setTimeout(150_000);
    await setupOracle(page);
    await page.goto('/');
    const source = await fixture();
    const original = await inspect(page, source);
    expect(original.pages.map(p => p.size)).toEqual([[360, 240], [320, 220]]);
    expect(original.pages[0].text).toContain(marker);
    expect(original.attachments).toEqual([{ name: 'qa.txt', content: 'Synthetic attachment payload' }]);
    expect(original.permissions).toBeNull();

    await page.locator('#tools').getByRole('button', { name: /^Proteggi PDF/ }).click();
    await page.locator('input[type=file]').setInputFiles({ name: 'roundtrip.pdf', mimeType: 'application/pdf', buffer: source });
    const inputs = page.locator('.protect-password-grid input');
    const protect = page.locator('.protect-main-action');
    await expect(protect).toBeDisabled();
    await inputs.nth(0).fill('short');
    await inputs.nth(1).fill('short');
    await expect(protect).toBeDisabled();
    await inputs.nth(0).fill(password);
    await expect(protect).toBeDisabled();
    await inputs.nth(1).fill(password);
    if (restricted) {
      await page.locator('.protect-advanced summary').click();
      const checks = page.locator('.protect-permissions input[type=checkbox]');
      await expect(checks).toHaveCount(3);
      for (const box of await checks.all()) await box.uncheck();
    }
    await expect(protect).toBeEnabled();
    await protect.click();
    await expect(page.getByRole('heading', { name: 'PDF protetto', exact: true })).toBeVisible({ timeout: 60_000 });
    const encrypted = await downloadPdf(page, page.locator('.protect-result').getByRole('button', { name: 'Scarica PDF' }), 'roundtrip-protetto.pdf');
    const raw = encrypted.toString('latin1');
    expect(raw).toMatch(/\/Encrypt\s+\d+\s+\d+\s+R/);
    expect(raw).toMatch(/\/CFM\s*\/AESV3\b/);
    expect(raw).toMatch(/\/Length\s+256\b/);
    expect(await inspect(page, encrypted)).toEqual({ error: 'PasswordException', code: 1 });
    expect(await inspect(page, encrypted, 'wrong-password')).toEqual({ error: 'PasswordException', code: 2 });
    const opened = await inspect(page, encrypted, password);
    expect(opened.pages).toEqual(original.pages);
    expect(opened.attachments).toEqual(original.attachments);
    expect(opened.permissions).not.toBeNull();
    for (const flag of Object.values(opened.flags)) {
      expect(typeof flag).toBe('number');
      expect(opened.permissions.includes(flag)).toBe(!restricted);
    }

    await page.goto('/');
    await page.locator('#tools').getByRole('button', { name: /^Sblocca PDF/ }).click();
    const input = page.locator('input[type=file]');
    await input.setInputFiles({ name: 'roundtrip-protetto.pdf', mimeType: 'application/pdf', buffer: encrypted });
    const field = page.getByPlaceholder('Password del PDF');
    const unlock = page.locator('.unlock-action-panel').getByRole('button', { name: 'Sblocca PDF' });
    await expect(unlock).toBeDisabled();
    await field.fill('wrong-password');
    await unlock.click();
    await expect(page.getByRole('alert')).toContainText(/password/i, { timeout: 60_000 });
    await expect(page.locator('.unlock-result-card')).toHaveCount(0);
    await field.fill(password);
    await unlock.click();
    await expect(page.getByRole('heading', { name: 'PDF sbloccato', exact: true })).toBeVisible({ timeout: 60_000 });
    const unlocked = await downloadPdf(page, page.locator('.unlock-result-card').getByRole('button', { name: 'Scarica PDF' }), 'roundtrip-protetto-sbloccato.pdf');
    const restored = await PDFDocument.load(unlocked, { updateMetadata: false });
    expect(restored.isEncrypted).toBe(false);
    expect(restored.getTitle()).toBe(marker);
    expect(restored.getAuthor()).toBe('Synthetic test');
    expect(restored.getForm().getTextField('test-field').getText()).toBe('FORM VALUE');
    const final = await inspect(page, unlocked);
    expect(final.pages).toEqual(original.pages);
    expect(final.attachments).toEqual(original.attachments);
    expect(final.permissions).toBeNull();
    await input.setInputFiles({ name: 'unlocked.pdf', mimeType: 'application/pdf', buffer: unlocked });
    await expect(page.getByRole('heading', { name: 'Questo PDF è già sbloccato' })).toBeVisible();
    await expect(page.locator('.unlock-result-card')).toHaveCount(0);
  });
}
