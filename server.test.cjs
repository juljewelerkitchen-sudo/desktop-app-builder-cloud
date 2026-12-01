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
 assert.equal((await rpc('tools/list',{})).body.result.tools.length,4);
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
