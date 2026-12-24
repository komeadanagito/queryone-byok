//! Checks the model workspace after a cold launch with delayed model discovery.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let playwright;
try { playwright = createRequire(import.meta.url)('playwright'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

test('cold launch groups by provider and keeps manual flat view available', {
  skip: !playwright && 'requires Playwright',
}, async t => {
  const browser = await playwright.webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', viewport:{width:1080,height:720}});
  page.setDefaultTimeout(3500);
  await page.route('**/*', async route => {
    const path = new URL(route.request().url()).pathname.split('/__byok-api__/')[1] ?? '';
    if (path.startsWith("api/providers/")) return route.fulfill({json:{models:[], providers:[]}});
    if (path.startsWith('assets/') || path === '') {
      return route.fulfill({path:fileURLToPath(new URL('../dist/'+(path || 'index.html'),import.meta.url))});
    }
    if (path === 'api/models') {
      await new Promise(resolve => setTimeout(resolve, 300));
      return route.fulfill({json:[{model_hash:'demo', model_type:'openai', display_name:'Demo', model_id:'demo', base_url:'https://api.example.com/v1', group_name:'Example'}]});
    }
    return route.fulfill({json:path === 'api/harness/cursor/status' ? {ca:'ready',settings_applied:true} : []});
  });
  await page.goto('http://localhost/__byok-api__/#/harness/cursor');
  const provider = page.getByRole('button',{name:'按供应商'});
  await provider.waitFor();
  assert.equal(await provider.getAttribute('aria-pressed'),'true');
  assert.ok(await provider.evaluate(el => parseFloat(getComputedStyle(el).borderRadius) >= 12));
  await page.getByRole('button',{name:'默认平铺'}).click();
  assert.equal(await provider.getAttribute('aria-pressed'),'false');
});
