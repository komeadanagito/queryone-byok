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
    if (path === 'api/providers/acp') return route.fulfill({json:null});
    if (path.startsWith("api/providers/")) return route.fulfill({json:{models:[], providers:[]}});
    if (path.startsWith('assets/') || path === '') {
      return route.fulfill({path:fileURLToPath(new URL('../dist/'+(path || 'index.html'),import.meta.url))});
    }
    if (path === 'api/plugins') {
      const models = [true, true, false].map((enabled, i) => ({
        id: 'demo-'+i, displayName: 'Tool '+i, pluginId: 'tools', pluginName: 'Tools', enabled,
      }));
      const account = {id:'a',displayName:'Demo account',metrics:[],state:{status:'ready'}};
      const resource = {type:'account',displayName:'Accounts',add:[],actions:[],resources:[account]};
      return route.fulfill({json:[
        {id:'tools',name:'Tools',resources:[resource],providers:[{id:'tools',configured:true,models}]},
        {id:'empty',name:'Empty',resources:[{...resource,resources:[]}],providers:[{configured:false,models:[]}]},
      ]});
    }
    if (path === 'api/models') {
      await new Promise(resolve => setTimeout(resolve, 300));
      return route.fulfill({json:[{model_hash:'demo', model_type:'openai', display_name:'Demo', model_id:'demo', base_url:'https://api.example.com/v1', group_name:'Example'},
        {model_hash:'acp-one',display_name:'Native',model_id:'one',group_name:'Renamed',base_url:'acp://antigravity',gateway_capabilities:{efforts:[]}},
        {model_hash:'magpie-two',display_name:'Local',model_id:'two',group_name:'Local gateway',base_url:'http://127.0.0.1:9000',gateway_capabilities:{efforts:[]}},
      ]});
    }
    return route.fulfill({json:path === 'api/harness/cursor/status' ? {ca:'ready',settings_applied:true} : []});
  });
  await page.goto('http://localhost/__byok-api__/#/harness/cursor');
  const provider = page.getByRole('button',{name:'按供应商'});
  await provider.waitFor();
  assert.equal(await provider.getAttribute('aria-pressed'),'true');
  assert.ok(await provider.evaluate(el => parseFloat(getComputedStyle(el).borderRadius) >= 12));
  const group = page.getByRole('button', {name:/Example/, expanded:false});
  await group.waitFor();
  assert.match(await group.innerText(), /1 个模型/);
  assert.equal(await group.getByText('订阅插件').count(), 0);
  const plugin = page.getByRole('button', {name:/Tools/, expanded:false});
  assert.match(await plugin.innerText(), /订阅插件[\s\S]*2 个模型/);
  assert.equal(await page.getByRole('button',{name:'分组设置'}).count(), 1);
  const acp = page.getByRole('button',{name:/Renamed.*ACP/});
  await acp.locator('..').getByText('配置模型').click();
  await page.getByText('Antigravity (ACP)',{exact:true}).waitFor();
  await page.getByRole('button',{name:'完成'}).click();
  await page.getByRole('button',{name:/Local gateway.*Magpie/}).waitFor();
  const tools = plugin.locator('..');
  await tools.getByText('添加账号').click();
  await page.getByText('添加 Tools 账号').waitFor();
  await page.getByRole('button',{name:'完成'}).click();
  await tools.getByText('账号管理').click();
  await page.getByText('Demo account').waitFor();
  await page.getByRole('button',{name:'完成'}).click();
  await plugin.click();
  await page.getByRole('button',{name:'设置',exact:true}).first().click();
  await page.getByText('Tools 账号管理').waitFor();
  await page.getByRole('button',{name:'完成'}).click();
  const empty = page.getByRole('button',{name:/Empty/}).locator('..');
  await empty.getByText('添加账号').waitFor();
  assert.equal(await empty.getByText('账号管理').count(), 0);
  await group.click();
  await page.getByRole('button', {name:/Example/, expanded:true}).waitFor();
  await page.getByRole('button',{name:'默认平铺'}).click();
  assert.equal(await provider.getAttribute('aria-pressed'),'false');
  await page.getByRole('button',{name:/Renamed.*ACP/,expanded:true}).waitFor();
  assert.equal(await page.locator('[data-model-hash^="acp-"]').count(), 0);
});
