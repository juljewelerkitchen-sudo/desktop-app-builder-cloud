'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createApp}=require('./server.cjs');
test('MCP draft, revision, explicit approval, protected access, build state and download',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'builder-test-'));
 const secret='x'.repeat(40);
 const server=createApp({secret,root,baseUrl:'https://example.test',builder:async dir=>{await fs.mkdir(path.join(dir,'dist'));await fs.writeFile(path.join(dir,'dist','installer.exe'),'MZ test fixture (not executable)');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const rpc=async(method,params,authorized=true)=>{
  const response=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(authorized?{Authorization:'Bearer '+secret}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
  return {status:response.status,body:await response.json()};
 };
 const tool=async(name,args)=>(await rpc('tools/call',{name,arguments:args})).body.result;
 const unpack=r=>JSON.parse(r.content[0].text);
 assert.equal((await rpc('tools/list',{},false)).status,401);
 assert.equal((await rpc('tools/list',{})).body.result.tools.length,12);
 const data={name:'Тест',html:'<h1>Тест</h1>',css:'',js:''};
 const draft=unpack(await tool('create_draft',data));assert.equal(draft.status,'draft');
 const a={project_id:draft.project_id,revision:1};
 assert.equal((await tool('build_installer',{...a,confirm_build:false})).isError,true);
 const next=unpack(await tool('revise_draft',{...a,html:'<h1>Новая версия</h1>',css:'',js:''}));assert.equal(next.revision,2);
 assert.equal((await tool('build_installer',{...a,confirm_build:true})).isError,true);
 assert.equal(unpack(await tool('build_installer',{...a,revision:2,confirm_build:true})).status,'building');
 let status;
 for(let i=0;i<100;i++){status=unpack(await tool('build_status',{project_id:a.project_id}));if(status.status!=='building')break;await new Promise(r=>setTimeout(r,20));}
 assert.equal(status.status,'ready');
 const downloaded=await fetch(base+new URL(status.download_url).pathname);assert.equal(downloaded.status,200);assert.match(await downloaded.text(),/^MZ/);
 assert.equal((await fetch(base+'/download/not-a-valid-token')).status,404);
});


test('Real Windows NSIS installer through the MCP API',{timeout:16*60*1000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'real-installer-test-'));
 const secret=require('node:crypto').randomBytes(32).toString('hex');
 const server=createApp({secret,root,baseUrl:'https://example.test'});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const call=async(name,args)=>{
  const response=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+secret},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  assert.equal(response.status,200);
  const result=(await response.json()).result;
  assert.ok(!result.isError,result.content[0].text);
  return JSON.parse(result.content[0].text);
 };
 const draft=await call('create_draft',{name:'Hello Desktop',html:'<h1>Привет!</h1><p>Проверка настоящего приложения.</p><button id="button">Нажми</button><output id="out"></output>',css:'body{font-family:sans-serif;padding:32px}',js:"document.getElementById('button').onclick=()=>document.getElementById('out').textContent='Работает!';"});
 const request={project_id:draft.project_id,revision:draft.revision,confirm_build:true};
 const started=await call('build_installer',request);
 assert.equal(started.status,'building');
 console.log('REAL_INSTALLER_TEST: Electron Builder started');
 let status=started;
 const deadline=Date.now()+15*60*1000+10000;
 while(status.status==='building'&&Date.now()<deadline){
  await new Promise(r=>setTimeout(r,2000));
  status=await call('build_status',{project_id:draft.project_id});
 }
 assert.equal(status.status,'ready',JSON.stringify(status));
 const response=await fetch(base+new URL(status.download_url).pathname);
 assert.equal(response.status,200);
 const bytes=Buffer.from(await response.arrayBuffer());
 assert.ok(bytes.length>1000000,'Expected a real Electron installer, not a fixture');
 assert.equal(bytes.subarray(0,2).toString(),'MZ');
 const peOffset=bytes.readUInt32LE(60);
 assert.ok(peOffset+24<bytes.length);
 assert.equal(bytes.subarray(peOffset,peOffset+4).toString('hex'),'50450000');
 const original=await fs.readFile(path.join(root,draft.project_id,'dist','installer.exe'));
 const hash=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
 assert.equal(hash(bytes),hash(original));
 console.log('REAL_INSTALLER_TEST: PASS bytes='+bytes.length+' sha256='+hash(bytes)+' PE signature valid, download verified');
});

test('Individual accounts, language settings and consensual sharing',async t=>{
 const crypto=require('node:crypto'), root=await fs.mkdtemp(path.join(os.tmpdir(),'accounts-test-'));
 const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
 const alice='a'.repeat(48),bob='b'.repeat(48);
 const server=createApp({accountHashes:{alice:hash(alice),bob:hash(bob)},root,baseUrl:'https://example.test',builder:async dir=>{await fs.mkdir(path.join(dir,'dist'));await fs.writeFile(path.join(dir,'dist','installer.exe'),'MZ test fixture');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await fs.rm(root,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+server.address().port;
 const call=async(token,name,args={})=>{
  const response=await fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  assert.equal(response.status,200);const r=(await response.json()).result;return r.isError?{error:r.content[0].text}:JSON.parse(r.content[0].text);
 };
 assert.equal((await call(alice,'set_language',{language:'en'})).language,'en');
 assert.equal((await call(bob,'get_preferences')).language,'ru');
 const p=await call(alice,'create_draft',{name:'Private',html:'<h1>Private</h1>',css:'',js:''});
 assert.equal(p.language,'en');
 assert.equal((await call(bob,'list_projects')).projects.length,0);
 assert.match((await call(bob,'build_status',{project_id:p.project_id})).error,/Проект не найден/);
 assert.ok((await call(bob,'revise_draft',{project_id:p.project_id,revision:1,html:'X',css:'',js:''})).error);
 assert.ok((await call(bob,'build_installer',{project_id:p.project_id,revision:1,confirm_build:true})).error);
 assert.ok((await call(bob,'share_project',{project_id:p.project_id,confirm_share:true})).error);
 assert.ok((await call(alice,'share_project',{project_id:p.project_id,confirm_share:false})).error);
 const share=await call(alice,'share_project',{project_id:p.project_id,confirm_share:true});
 assert.ok((await call(bob,'revoke_share',{share_code:share.share_code})).error);
 const copy=await call(bob,'import_project',{share_code:share.share_code});
 assert.notEqual(copy.project_id,p.project_id);assert.equal(copy.name,'Private');
 assert.ok((await call(bob,'import_project',{share_code:share.share_code})).error);
 assert.ok((await call(alice,'build_status',{project_id:copy.project_id})).error);
 const changed=await call(bob,'revise_draft',{project_id:copy.project_id,revision:1,html:'<h1>Copy</h1>',css:'',js:''});
 assert.equal(changed.revision,2);assert.equal((await call(alice,'build_status',{project_id:p.project_id})).revision,1);
 await call(alice,'build_installer',{project_id:p.project_id,revision:1,confirm_build:true});
 let status;
 for(let i=0;i<100;i++){status=await call(alice,'build_status',{project_id:p.project_id});if(status.status!=='building')break;await new Promise(r=>setTimeout(r,20));}
 assert.equal(status.status,'ready');
 assert.ok((await call(bob,'share_installer',{project_id:p.project_id,confirm_share:true})).error);
 assert.ok((await call(alice,'share_installer',{project_id:p.project_id,confirm_share:false})).error);
 const shared=await call(alice,'share_installer',{project_id:p.project_id,confirm_share:true});
 const url=base+new URL(shared.share_url).pathname;
 assert.equal((await fetch(url)).status,200);
 assert.equal((await call(alice,'revoke_share',{share_code:shared.share_code})).revoked,true);
 assert.equal((await fetch(url)).status,404);
 console.log('ACCOUNT_ISOLATION_TEST: PASS languages, project copies, consent and share revocation');
});
test('OAuth introspection rejects invalid identity, audience, scope and expiration',async t=>{
 const issuer='https://issuer.example.test', resource='https://example.test/mcp';
 const valid={active:true,iss:issuer,sub:'alice',aud:resource,scope:'desktop:use',exp:Math.floor(Date.now()/1000)+3600};
 const variants={valid,other:{...valid,sub:'bob'},badAudience:{...valid,aud:'https://other.example.test'},badScope:{...valid,scope:'other'},expired:{...valid,exp:1},inactive:{...valid,active:false},badIssuer:{...valid,iss:'https://other.example.test'},noSubject:{...valid,sub:''}};
 const server=createApp({baseUrl:'https://example.test',oauth:{issuer,endpoint:issuer+'/introspect',clientId:'test',clientSecret:'fixture'},fetch:async(url,options)=>({ok:true,json:async()=>variants[options.body.get('token')]||{active:false}})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 const base='http://127.0.0.1:'+server.address().port;
 const rpc=async(token,name,args={})=>fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
 const meta=await (await fetch(base+'/.well-known/oauth-protected-resource')).json();assert.equal(meta.resource,resource);
 for(const token of ['badAudience','badScope','expired','inactive','badIssuer','noSubject'])assert.equal((await rpc(token,'get_preferences')).status,401);
 const create=await rpc('valid','create_draft',{name:'OAuth fixture',html:'<h1>Demo</h1>',css:'',js:''});
 assert.equal(create.status,200);const p=JSON.parse((await create.json()).result.content[0].text);
 const access=await rpc('other','build_status',{project_id:p.project_id});assert.equal((await access.json()).result.isError,true);
 console.log('OAUTH_VALIDATION_TEST: PASS issuer, subject, audience, scope, expiry and isolation (mock provider)');
});

test('Persistent project and language survive server restart, with isolated storage accounts',async t=>{
 const crypto=require('node:crypto'), secretA='a'.repeat(48),secretB='b'.repeat(48);
 const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
 const records=new Map(), prefs=new Map();
 const storage={async call(owner,operation,payload={}){
  if(operation==='health')return {ok:true,storage:'supabase'};
  if(operation==='get_language')return {language:prefs.get(owner)||'ru',selected:prefs.has(owner)};
  if(operation==='set_language'){prefs.set(owner,payload.language);return {language:payload.language,selected:true};}
  if(operation==='list')return [...records.values()].filter(p=>p.owner===owner);
  if(operation==='create'){const p={...payload,owner,id:crypto.randomUUID(),revision:1};records.set(p.id,p);return p;}
  const p=records.get(payload.id);if(!p||p.owner!==owner)return null;
  if(operation==='get')return p;
  if(operation==='revise'){if(p.revision!==payload.revision)return null;const next={...p,html:payload.html,css:payload.css,js:payload.js,revision:p.revision+1};records.set(p.id,next);return next;}
  throw Error('unexpected operation');
 }};
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'persistent-test-'));
 let server;
 async function start(){server=createApp({accountHashes:{alice:hash(secretA),bob:hash(secretB)},root,baseUrl:'https://example.test',storage});await new Promise(r=>server.listen(0,'127.0.0.1',r));}
 async function stop(){if(server?.listening){server.closeAllConnections();await new Promise(r=>server.close(r));}}
 t.after(async()=>{await stop();await fs.rm(root,{recursive:true,force:true});});
 const invoke=async(token,name,args={})=>{
  const r=await fetch('http://127.0.0.1:'+server.address().port+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
  const res=(await r.json()).result;return res.isError?{error:res.content[0].text}:JSON.parse(res.content[0].text);
 };
 await start();
 await invoke(secretA,'set_language',{language:'en'});
 const p=await invoke(secretA,'create_draft',{name:'Persist',html:'<h1>Test</h1>',css:'',js:''});
 assert.equal(p.language,'en');
 const share=await invoke(secretA,'share_project',{project_id:p.project_id,confirm_share:true});
 const copy=await invoke(secretB,'import_project',{share_code:share.share_code});assert.notEqual(copy.project_id,p.project_id);
 await stop();await start();
 assert.equal((await invoke(secretA,'get_preferences')).language,'en');
 assert.equal((await invoke(secretB,'get_preferences')).language,'ru');
 assert.equal((await invoke(secretA,'get_project',{project_id:p.project_id})).html,'<h1>Test</h1>');
 assert.ok((await invoke(secretB,'get_project',{project_id:p.project_id})).error);
 assert.equal((await invoke(secretB,'list_projects')).projects.length,1);
 const revised=await invoke(secretA,'revise_draft',{project_id:p.project_id,revision:1,html:'<h1>Updated</h1>',css:'',js:''});
 assert.equal(revised.revision,2);
 assert.ok((await invoke(secretA,'revise_draft',{project_id:p.project_id,revision:1,html:'Stale',css:'',js:''})).error);
 console.log('PERSISTENCE_MOCK_TEST: PASS restart, ownership, revision, share copy and language');
});
test('Supabase OAuth rejects wrong resource audience and accepts only verified configured client',async t=>{
 const issuer='https://issuer.example.test/auth/v1', resource='https://example.test/mcp', clientId='approved-client';
 const subject='aa11aa11-aa11-4aa1-8aa1-aa11aa11aa11';
 const valid={iss:issuer,sub:subject,client_id:clientId,aud:resource,scope:'desktop:use',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600};
 const tok=c=>'e30.'+Buffer.from(JSON.stringify(c)).toString('base64url')+'.fixture';
 const verified=tok(valid);
 const server=createApp({baseUrl:'https://example.test',storage:{call:async()=>({ok:true,storage:'supabase',language:'ru',selected:false})},supabaseAuth:{issuer,clientId,publishableKey:'fixture'},fetch:async(url,opt)=>({ok:opt.headers.Authorization==='Bearer '+verified,json:async()=>({id:subject})})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 const url='http://127.0.0.1:'+server.address().port+'/mcp';
 const call=token=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'ping'})});
 assert.equal((await call(verified)).status,200);
 for(const claims of [{...valid,aud:'authenticated'},{...valid,client_id:'other'},{...valid,scope:'openid'},{...valid,exp:1},{...valid,sub:'bb11aa11-aa11-4aa1-8aa1-aa11aa11aa11'}])assert.equal((await call(tok(claims))).status,401);
 console.log('SUPABASE_AUTH_MOCK_TEST: PASS strict resource, client, expiry, scope and issuer verification');
});
