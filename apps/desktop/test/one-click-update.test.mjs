//! Confirming the update prompt starts installation without navigating to settings.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";

const read = path => readFileSync(new URL("../src/" + path, import.meta.url),"utf8");
test("confirmation installs directly and locks the prompt while working",()=>{
 const layout=read("shell/AppLayout.tsx");
 const handler=layout.slice(layout.indexOf("const handleConfirmUpdateReminder"),layout.indexOf("return <PageLayout"));
 assert.match(handler,/updateStore\.install\(/);
 assert.doesNotMatch(handler,/navigate\(/);
 assert.match(layout.slice(layout.indexOf('id="app-update-reminder-dialog"')), /busy=\{installing\}/);
});
test("two confirmations run one installer and a failure allows another attempt",async()=>{
 const code=stripTypeScriptTypes(read("shared/store/updateStore.ts")).replace(/import[^;]+;/g,"").replaceAll("export ","");
 let calls=0;
 const native={hasNativeAppLifecycle:()=>true,checkForUpdate:async()=>({version:"1.0.3",canInstallInApp:true}),installUpdate:async()=>{if(++calls===1)throw Error("offline")}};
 const store=new Function("native","const {hasNativeAppLifecycle,checkForUpdate,installUpdate}=native;"+code+";return updateStore")(native);
 await store.check();
 await Promise.allSettled([store.install(),store.install()]);
 assert.equal(calls,1);
 assert.equal(store.getSnapshot().installing,false);
 await store.install();
 assert.equal(calls,2);
 assert.equal(store.getSnapshot().installing,true);
 await store.install();
 assert.equal(calls,2);
});
