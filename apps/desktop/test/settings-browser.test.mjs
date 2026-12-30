//! Checks settings visibility and plugin navigation without a configured backend.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let playwright;
try { playwright = createRequire(import.meta.url)('playwright'); }
catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }

async function settingsPage(t, viewport) {
  const browser = await playwright.webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({locale:'zh-CN', viewport});
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname.split('/__byok-api__/')[1] ?? '';
    if (path.startsWith('assets/') || !path) {
      return route.fulfill({path:fileURLToPath(new URL('../dist/'+(path || 'index.html'),import.meta.url))});
    }
    return route.fulfill({status:404});
  });
  return page;
}

test('startup page is the first setting and visible on entry', {
  skip: !playwright && 'requires Playwright',
}, async t => {
  const page = await settingsPage(t, {width:900,height:620});
  await page.goto('http://localhost/__byok-api__/#/settings');
  const startup = page.getByLabel('启动页面',{exact:true}).first();
  await startup.waitFor({timeout:5000});
  const box = await startup.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 620, 'startup selector must be on the first screen');
  assert.equal(await page.locator('section strong').first().innerText(), '启动页面');
});

test('plugin settings remain accessible between remote and system settings before CA setup', {
  skip: !playwright && 'requires Playwright',
}, async t => {
  const page = await settingsPage(t, {width:1080,height:720});
  await page.goto('http://localhost/__byok-api__/#/harness/cursor');
  await page.getByText('手机遥控',{exact:true}).first().waitFor({timeout:4000});
  assert.match(await page.locator('body').innerText(), /手机遥控\s*插件配置\s*系统设置/);
  await page.getByText('插件配置',{exact:true}).first().click();
  await page.getByText('Magpie',{exact:true}).first().waitFor({timeout:4000});
  assert.match(page.url(), /#\/plugins$/);
});
