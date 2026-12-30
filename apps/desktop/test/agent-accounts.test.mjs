//! Exercises account actions on the packaged UI against a private in-memory CLI fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const base = process.env.QUERYONE_TEST_DESKTOP;
const require = createRequire(import.meta.url);
const capture = process.env.QUERYONE_TEST_SCREENSHOTS;

test("desktop login never opens a separate console or terminal emulator", () => {
  const login = readFileSync(new URL("../../../server/src/local_app/agent_accounts/login.rs", import.meta.url), "utf8");
  const terminal = /CREATE_NEW_CONSOLE|gnome-terminal|x-terminal-emulator|konsole|xterm/.exec(login);
  assert.equal(terminal?.[0], undefined, "browser authorization must run without a terminal window");
});

async function screenshot(page, name) {
  if (!capture) return;
  await page.mouse.move(10, 10);
  await page.getByRole("tooltip").waitFor({state:"hidden"});
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))));
  await page.screenshot({ path: capture + "/" + name + ".png" });
}

const plans = {codex:"ChatGPT Pro Lite", claude_code:"Claude Max", opencode:"OpenCode Go Plus", grok:"SuperGrok Pro"};

async function fixture(t, agent, routeName, theme, missing=false, quota=()=>[]) {
  const browser = await require("playwright").chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN", viewport: {width:1080,height:720} });
  page.setDefaultTimeout(4500);
  const errors = [];
  const events = [];
  let refreshes = 0;
  const provider = {codex:"Codex", claude_code:"Claude Code", opencode:"OpenCode", grok:"Grok"}[agent];
  let accounts = [
    {id:"a", name:"work@example.org", provider, plan_label:plans[agent], api_key:false, active:true, saved:false},
  ];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (m.type() === "error" && m.text().includes("TypeError")) errors.push(m.text()); });
  await page.addInitScript(theme => {
    localStorage.setItem("queryone-byok.theme", theme);
    localStorage.setItem("queryone-byok.locale", "zh-CN");
  }, theme);
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/__byok-api__/")) return route.abort();
    const path = url.pathname.slice("/__byok-api__/".length);
    const reply = json => route.fulfill({json});
    if (!path.startsWith("api/")) {
      return route.fulfill({path:fileURLToPath(new URL("../dist/" + (path || "index.html"),import.meta.url))});
    }
    if (path === "api/harness/cursor/status") return reply({ca:"missing",settings_applied:false});
    if (path === "api/providers/magpie" || path === "api/providers/acp") return reply(null);
    if (path === "api/desktop/open-external-url") {
      events.push(["opened",route.request().postDataJSON().url]);
      return route.fulfill({status:204});
    }
    if (path.endsWith("/cli-status") && missing) return reply({
      id:path.split("/")[2],installed:false,installed_version:null,latest_version:null,
      update_available:false,can_update:path.split("/")[2]!=="cursor",
      install_hint:"npm install -g opencode-ai@latest",
    });
    if (path.endsWith("/cli-update")) {
      events.push(path);
      assert.equal(route.request().method(),"POST");
      missing=false;
      return reply({status:{id:path.split("/")[2],installed:true,installed_version:"1.2.3",can_update:true}});
    }
    if (path.endsWith("/cli-status")) return reply({
      id:path.split("/")[2],installed:true,installed_version:"1.0.70",
      latest_version:"1.0.71",update_available:true,can_update:true,
    });
    if (path === "api/agents/" + agent + "/accounts") {
      if (route.request().method()==="GET") return reply(accounts);
      const data=route.request().postDataJSON();
      events.push(data.action);
      if (data.action === "connect") {
        accounts.unshift({id:"go",name:"Go key",provider:data.provider,plan_label:null,api_key:true,active:true,saved:true});
      }
      if (data.action === "import") {
        if (data.json.includes("invalid")) return route.fulfill({status:400,json:{message:"invalid_file"}});
        accounts.push({id:"b", name:"personal@example.org", provider, plan_label:null, api_key:true, active:false, saved:true});
      }
      if (data.action === "save") accounts.find(row=>row.id===data.id).saved=true;
      if (data.action === "switch") {
        for (const row of accounts) { row.active=row.id===data.id; row.saved=true; }
        accounts.sort((a,b)=>Number(b.active)-Number(a.active));
      }
      if (data.action === "rename") accounts.find(row=>row.id===data.id).name=data.name;
      if (data.action === "remove") accounts=accounts.filter(row=>row.id!==data.id);
      if (data.action === "login") return route.fulfill({status:400,json:{message:"not_installed"}});
      return reply(accounts);
    }
    if (path === "api/agents/" + agent) return reply({
      status:{id:agent,installed:true}, active_id:"official", mode:"direct",
      auth_file_path:null, auth_profiles:[], active_auth_profile_id:"",
      providers:[{id:"official",name:agent==="codex"?"OpenAI Official":agent==="opencode"?"OpenCode":"Anthropic Official",is_official:true,model_id:"",plugin_id:"",base_url:""}],
      claude_desktop:agent==="claude_code"?{supported:true,installed:false}:null,
    });
    if(path.endsWith("/quotas")) { refreshes++; return reply(quota()); }
    return reply([]);
  });
  await page.goto(base+"/__byok-api__/#/harness/"+routeName);
  return {page,events,errors,refreshes:()=>refreshes};
}

for (const [id,routeName] of [["codex","codex"],["claude_code","claude"],["opencode","opencode"],["grok","cursor"]]) {
  test(id+" can sign in and switch accounts without overwriting a login on import", {skip:!base}, async t=>{
    const {page,events,errors,refreshes}=await fixture(t,id,routeName,id==="claude_code"?"default-dark":"default-light");
    const trigger=page.getByRole("button",{name:"登录与账号管理",exact:true});
    await trigger.waitFor();
    if (id==="grok") {
      assert.deepEqual(errors, []);
      for (const label of ["Grok Build (Cursor)","Grok Build (CLI)","需要先初始化本地 CA"]) {
        await page.getByText(label,{exact:true}).waitFor();
      }
    }
    await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))));
    await screenshot(page,id+"-page");
    await trigger.click();
    const dialog=page.getByRole("dialog");
    const button=name=>dialog.getByRole("button",{name,exact:true});
    await dialog.getByText("work@example.org").waitFor();
    await button("保存当前账号").click();
    await button("重命名 work@example.org").waitFor();
    const input=dialog.locator('input[type=file]');
    const file=body=>input.setInputFiles({name:id==="claude_code"?".credentials.json":"auth.json",mimeType:"application/json",buffer:Buffer.from(body)});
    await file('{"invalid":"do-not-display"}');
    await dialog.getByRole("alert").waitFor();
    assert.doesNotMatch(await dialog.innerText(),/do-not-display|invalid_file/);
    await file('{"example":"private-value"}');
    await dialog.getByText("personal@example.org").waitFor();
    await dialog.locator('[data-active="true"]').getByText(plans[id],{exact:true}).waitFor();
    await dialog.locator('[data-active="false"]').getByText("方案未知",{exact:true}).waitFor();
    assert.deepEqual(events,["save","import","import"]);
    await page.getByRole("tooltip").waitFor({state:"hidden"});
    await screenshot(page,id+"-accounts");
    const before=refreshes();
    const quota = id==="grok" ? null : page.waitForResponse(r=>r.url().includes("/quotas"));
    await button("切换").click();
    await dialog.locator('[data-active="true"]').getByText("personal@example.org").waitFor();
    await dialog.locator('[data-active="false"]').getByText(plans[id],{exact:true}).waitFor();
    await dialog.locator('[data-active="true"]').getByText("方案未知",{exact:true}).waitFor();
    if(quota) await quota;
    if(id!=="grok") assert.ok(refreshes()>before);
    await button("重命名 work@example.org").click();
    await dialog.getByRole("textbox").fill("团队账号");
    await dialog.getByRole("textbox").press("Enter");
    await button("移除 团队账号").click();
    await button("确认移除").click();
    await button("移除 团队账号").waitFor({state:"hidden"});
    await button(id === "opencode" ? "登录 OpenCode" : "登录新账号").click();
    await dialog.getByRole("alert").waitFor();
    assert.doesNotMatch(await dialog.innerText(),/not_installed|private-value/);
    assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/private-value|example.org/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state:"hidden"});
    assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
    assert.deepEqual(events,["save","import","import","switch","rename","remove","login"]);
    assert.deepEqual(errors,[]);
  });
}

for (const [id,route] of [["codex","codex"],["claude_code","claude"],["opencode","opencode"],["antigravity","antigravity"],["grok","cursor"]]) {
  test(id+" installs in the background and updates the installed version without launching a website", {skip:!base}, async t=>{
    const {page,events,errors}=await fixture(t,id,route,"default-light",true);
    const install=page.getByRole("button",{name:"安装",exact:true});
    await install.waitFor();
    assert.equal(await page.getByText("前往下载",{exact:true}).count(),0);
    if (id === "opencode") await screenshot(page,"opencode-install");
    await install.click();
    await page.getByText("v1.2.3",{exact:true}).waitFor();
    assert.deepEqual(events,["api/agents/"+id+"/cli-update"]);
    assert.deepEqual(errors,[]);
  });
}

test("browser login exposes only an authorization button and cancellation drops the old link", {skip:!base}, async t=>{
  const {page,events,errors}=await fixture(t,"codex","codex","default-light");
  const href="https://auth.openai.com/oauth/authorize?state=synthetic&client_id=example";
  await page.evaluate(href=>{
    const original=window.fetch.bind(window);
    window.fetch=async(input,opts)=>{
      if (!String(input).endsWith("/accounts") || !opts?.body?.includes('"login"')) return original(input,opts);
      const encode=value=>new TextEncoder().encode(value);
      const body=new ReadableStream({
        start(ctrl) {
          const step=JSON.stringify({url:href});
          ctrl.enqueue(encode("\n"+step.slice(0,12)));
          ctrl.enqueue(encode(step.slice(12)+"\n"));
          window.completeTestLogin=()=>{
            ctrl.enqueue(encode(JSON.stringify({accounts:[{id:"new",name:"new@example.org",provider:"Codex",active:true,saved:true,api_key:false,plan_label:"ChatGPT Go"}]})+"\n"));
            ctrl.close();
          };
          opts.signal.addEventListener("abort",()=>{ window.closedLogin=true; ctrl.error(new Error("aborted")); },{once:true});
        },
      });
      return new Response(body,{headers:{"content-type":"application/x-ndjson"}});
    };
  },href);
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  await button("登录新账号").click();
  await button("打开授权页面").waitFor();
  assert.doesNotMatch(await dialog.innerText(),/终端|synthetic/);
  await screenshot(page,"browser-login");
  await button("打开授权页面").click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>window.closedLogin);
  await button("打开授权页面").waitFor({state:"hidden"});
  await dialog.getByText("work@example.org").waitFor();
  assert.deepEqual(events,[["opened",href]]);
  await button("登录新账号").click();
  await button("打开授权页面").waitFor();
  await page.evaluate(()=>window.completeTestLogin());
  await dialog.getByText("new@example.org").waitFor();
  await dialog.getByText("ChatGPT Go").waitFor();
  assert.equal(await button("打开授权页面").count(),0);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/synthetic/);
  assert.deepEqual(errors,[]);
});

test("OpenCode starts its own Console authorization and shows the Go workspace key option", {skip:!base}, async t=>{
  const {page,events,errors}=await fixture(t,"opencode","opencode","default-light");
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  await dialog.getByText("work@example.org").waitFor();
  assert.equal(await button("登录 OpenCode").count(),1);
  assert.equal(await button("登录 ChatGPT").count(),0);
  assert.match(await dialog.innerText(),/OpenCode Go/);
  const href="https://opencode.ai/console/device?user_code=TEST-1234&client_id=opencode-cli";
  await page.evaluate(href=>{
    const original=window.fetch.bind(window);
    window.fetch=(url,opts)=>{
      if(!String(url).endsWith("/accounts") || !opts?.body?.includes('"login"')) return original(url,opts);
      window.loginRequest=[String(url),JSON.parse(opts.body)];
      const body=new ReadableStream({start(ctrl){
        ctrl.enqueue(new TextEncoder().encode(JSON.stringify({url:href})+"\n"));
        opts.signal.addEventListener("abort",()=>ctrl.error(new Error("aborted")),{once:true});
      }});
      return Promise.resolve(new Response(body,{headers:{"content-type":"application/x-ndjson"}}));
    };
  },href);
  await button("登录 OpenCode").click();
  await button("打开授权页面").waitFor();
  const [path,body]=await page.evaluate(()=>window.loginRequest);
  assert.match(path,/\/agents\/opencode\/accounts$/);
  assert.deepEqual(body,{action:"login"});
  assert.match(await dialog.innerText(),/TEST-1234/);
  assert.doesNotMatch(await dialog.innerText(),/ChatGPT|https:\/\//);
  await screenshot(page,"opencode-console");
  await button("打开授权页面").click();
  await page.keyboard.press("Escape");
  await button("打开授权页面").waitFor({state:"hidden"});
  assert.doesNotMatch(await dialog.innerText(),/TEST-1234/);
  assert.deepEqual(events,[["opened",href]]);
  assert.deepEqual(errors,[]);
});

test("OpenCode Go uses the native provider without asking for an ID or starting a browser", {skip:!base}, async t=>{
  const {page,events,errors}=await fixture(t,"opencode","opencode","default-light");
  let checked = 0;
  await page.route("**/agents/opencode/accounts/*/plan",async route=>{
    assert.ok(route.request().url().endsWith("/accounts/go/plan"));
    checked++;
    return route.fulfill({json:{plan_label:"OpenCode Go"}});
  });
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  await button("Go API Key").click();
  await dialog.getByText("OpenCode Go",{exact:true}).waitFor();
  assert.equal(await dialog.getByPlaceholder("服务商 ID").count(),0);
  assert.equal(await button("连接并使用").isDisabled(),true);
  const secret=dialog.locator('input[type="password"]');
  await secret.fill("   synthetic-private-key  ");
  await screenshot(page,"opencode-login");
  const posted=page.waitForRequest(r=>r.method()==="POST" && r.url().endsWith("/agents/opencode/accounts"));
  await button("连接并使用").click();
  assert.deepEqual((await posted).postDataJSON(),{action:"connect",provider:"opencode-go",key:"synthetic-private-key"});
  await dialog.locator('[data-active="true"]').getByText("Go key").waitFor();
  await dialog.locator('[data-active="true"]').getByText("OpenCode Go",{exact:true}).waitFor();
  assert.equal(checked,1);
  assert.deepEqual(events,["connect"]);
  assert.equal(await secret.count(),0);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/synthetic-private-key/);
  assert.deepEqual(errors,[]);
});

test("OpenCode keeps other providers separate and clears the Go key when changing providers", {skip:!base}, async t=>{
  const {page,events,errors}=await fixture(t,"opencode","opencode","default-light");
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  await button("Go API Key").click();
  const secret=dialog.locator('input[type="password"]');
  await secret.fill("go-only");
  await button("其他服务商").click();
  assert.equal(await secret.inputValue(),"");
  assert.deepEqual(events,[]);
  await dialog.getByPlaceholder("服务商 ID").fill("anthropic");
  await secret.fill("synthetic-private-key");
  const posted=page.waitForRequest(r=>r.method()==="POST" && r.url().endsWith("/agents/opencode/accounts"));
  await button("连接并使用").click();
  assert.deepEqual((await posted).postDataJSON(),{action:"connect",provider:"anthropic",key:"synthetic-private-key"});
  await dialog.getByText("Go key").waitFor();
  assert.deepEqual(events,["connect"]);
  assert.equal(await secret.count(),0);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/synthetic-private-key/);
  assert.deepEqual(errors,[]);
});

test("Grok refreshes its current subscription without exposing credentials or racing an account switch",{skip:!base},async t=>{
  const {page,errors}=await fixture(t,"grok","cursor","default-light");
  let plans=0;
  await page.route("**/agents/grok/accounts/*/plan",async route=>{
    plans++;
    assert.ok(route.request().url().endsWith("/accounts/a/plan"));
    return route.fulfill({json:{plan_label:"SuperGrok Heavy"}});
  });
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.locator('[data-active="true"]').getByText("SuperGrok Heavy").waitFor();
  await dialog.locator('input[type=file]').setInputFiles({name:"auth.json",mimeType:"application/json",buffer:Buffer.from("{}")});
  await dialog.getByRole("button",{name:"切换",exact:true}).click();
  await dialog.locator('[data-active="true"]').getByText("方案未知").waitFor();
  assert.equal(plans,1);
  assert.deepEqual(errors,[]);
});

test("OpenCode Go shows all three quota windows and clears a rejected subscription on refresh", {skip:!base}, async t=>{
  let denied=false;
  const {page,errors}=await fixture(t,"opencode","opencode","default-light",false,()=>[{
    provider_id:"official",status:denied?"unauthorized":"ok",balance:null,limit:null,unit:null,message:null,
    plan_label:denied?null:"OpenCode Go",windows:denied?[]:["5h","weekly","monthly"].map((label,i)=>({
      label,used_percent:20+i,remaining_percent:80-i,reset_at:null,
    })),
  }]);
  await page.route("**/agents/opencode/accounts",route=>route.fulfill({json:[
    {id:"go",name:"Test key",provider:"opencode-go",active:true,saved:true,api_key:true,plan_label:"OpenCode Go"},
  ]}));
  await page.route("**/agents/opencode/accounts/go/plan",route=>route.fulfill({json:{
    denied, plan_label:denied?null:"OpenCode Go",
  }}));
  await page.getByText("80%",{exact:true}).waitFor();
  await page.getByText("79%",{exact:true}).waitFor();
  await page.getByText("78%",{exact:true}).waitFor();
  await screenshot(page,"opencode-usage");
  await page.getByRole("button",{name:"登录与账号管理",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByText("OpenCode Go",{exact:true}).waitFor();
  denied=true;
  await dialog.getByRole("button",{name:"刷新账号",exact:true}).click();
  await dialog.getByText("方案未知",{exact:true}).waitFor();
  await dialog.getByRole("alert").filter({hasText:/密钥无效或工作区未开通 OpenCode Go/}).waitFor();
  await page.keyboard.press("Escape");
  await page.reload();
  await page.getByText(/密钥无效或工作区未开通 OpenCode Go/).waitFor();
  assert.equal(await page.getByText("80%",{exact:true}).count(),0);
  assert.deepEqual(errors,[]);
});
