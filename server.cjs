'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn} = require('node:child_process');

const schema = (properties, required) => ({type:'object',properties,required,additionalProperties:false});
const str = (maxLength) => ({type:'string',minLength:1,maxLength});
const id = str(80);
const rev = {type:'integer',minimum:1};
const htmlFields = {html:str(100000),css:{type:'string',maxLength:100000},js:{type:'string',maxLength:100000}};
const tool = (name,description,inputSchema,readOnlyHint,destructiveHint=false) =>
  ({name,description,inputSchema,annotations:{readOnlyHint,destructiveHint,openWorldHint:false}});
const tools = [
 tool('create_draft','Создать основу приложения, без сборки установщика.',schema({name:str(64),...htmlFields},['name','html','css','js']),false),
 tool('revise_draft','Доработать выбранную основу. Сборку не запускать.',schema({project_id:id,revision:rev,...htmlFields},['project_id','revision','html','css','js']),false,true),
 tool('build_installer','Собрать Windows x64 EXE только после явного выбора «Воплотить».',schema({project_id:id,revision:rev,confirm_build:{type:'boolean'}},['project_id','revision','confirm_build']),false),
 tool('build_status','Проверить сборку и получить временную ссылку на готовый установщик.',schema({project_id:id},['project_id']),true)
];
const mainScript = [
 "const {app,BrowserWindow,session}=require('electron');",
 "app.whenReady().then(()=>{",
 "session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));",
 "session.defaultSession.setPermissionCheckHandler(()=>false);",
 "session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('file:')&&!d.url.startsWith('data:')}));",
 "const w=new BrowserWindow({width:1000,height:700,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});",
 "w.webContents.setWindowOpenHandler(()=>({action:'deny'}));",
 "w.webContents.on('will-navigate',e=>e.preventDefault());",
 "w.webContents.on('will-redirect',e=>e.preventDefault());",
 "w.loadFile('index.html');",
 "}); app.on('window-all-closed',()=>app.quit());"
].join('\n');

function createApp(options={}) {
 const secret=options.secret || process.env.BUILDER_TOKEN || '';
 if(secret.length<32) throw Error('BUILDER_TOKEN must be at least 32 characters');
 const base=(options.baseUrl || process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/,'');
 const root=options.root || path.join(os.tmpdir(),'desktop-builder-'+crypto.randomUUID());
 const builder=options.builder || defaultBuild;
 const projects=new Map();
 let active=false;
 const ttl=60*60*1000;
 const now=()=>Date.now();
 const safeEqual=(a,b)=>{const x=Buffer.from(a||''),y=Buffer.from(b);return x.length===y.length&&crypto.timingSafeEqual(x,y);};
 const valid=(v,len,empty=false)=>typeof v==='string'&&v.length<=len&&(empty||v.trim().length>0);
 function draftInput(a){if(!valid(a.html,100000)||!valid(a.css,100000,true)||!valid(a.js,100000,true))throw Error('Неверные HTML/CSS/JS');return {html:a.html,css:a.css,js:a.js};}
 function find(a){const p=projects.get(a.project_id);if(!p)throw Error('Проект не найден или срок хранения истёк');return p;}
 function revision(p,a){if(a.revision!==p.revision)throw Error('Выберите текущую редакцию проекта');}
 function info(p){return {project_id:p.id,name:p.name,revision:p.revision,status:p.status,...(p.status==='ready'?{download_url:base?base+'/download/'+p.download:null,expires_at:new Date(p.expires).toISOString(),unsigned:true}:{}),...(p.status==='failed'?{message:'Сборка не завершилась. Проверьте конфигурацию сборщика.'}:{})};}
 async function cleanup(){for(const [key,p] of projects){if(p.status!=='building'&&p.expires<now()){projects.delete(key);await fs.rm(path.join(root,key),{recursive:true,force:true}).catch(()=>{});}}}
 async function run(p){
  const dir=path.join(root,p.id);
  try{
   await fs.mkdir(dir,{recursive:true});
   const config={name:'desktop-app-'+p.id.slice(0,8),productName:'Desktop App '+p.id.slice(0,8),version:'1.0.0',description:'Generated desktop app',author:'Desktop App Builder',main:'main.cjs',build:{appId:'org.desktopbuilder.app'+p.id.replace(/-/g,''),electronVersion:'45.5.0',npmRebuild:false,asar:true,files:['main.cjs','index.html','styles.css','renderer.js','package.json'],win:{target:[{target:'nsis',arch:['x64']}],signAndEditExecutable:false},nsis:{oneClick:false,allowToChangeInstallationDirectory:true,createDesktopShortcut:false,createStartMenuShortcut:true},artifactName:'installer.exe',directories:{output:'dist'}}};
   // User content is copied as inert renderer assets, never executed by the server.
   const csp="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'";
   const html='<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="styles.css"></head><body>'+p.html+'<script src="renderer.js"></script></body></html>';
   for(const [file,contents] of Object.entries({'package.json':JSON.stringify(config,null,2),'main.cjs':mainScript,'index.html':html,'styles.css':p.css,'renderer.js':p.js})) await fs.writeFile(path.join(dir,file),contents);
   await builder(dir);
   const artifact=path.join(dir,'dist','installer.exe');
   const stat=await fs.stat(artifact);
   if(!stat.isFile()||stat.size<2||stat.size>500*1024*1024)throw Error('Invalid artifact');
   const handle=await fs.open(artifact,'r');try{const bytes=Buffer.alloc(2);await handle.read(bytes,0,2,0);if(bytes.toString()!=='MZ')throw Error('Invalid executable');}finally{await handle.close();}
   p.download=crypto.randomBytes(32).toString('hex');p.status='ready';
  }catch(e){p.status='failed';console.error('Build failed:',String(e.message).slice(0,300));}
  finally{p.expires=now()+ttl;active=false;}
 }
 async function call(name,a){
  if(!a||typeof a!=='object'||Array.isArray(a))throw Error('Неверные параметры');
  await cleanup();
  if(name==='create_draft'){
   if(projects.size>=5)throw Error('Лимит тестовых проектов: 5 в час');
   if(!valid(a.name,64))throw Error('Укажите название приложения');
   const p={id:crypto.randomUUID(),name:a.name,...draftInput(a),revision:1,status:'draft',expires:now()+ttl};projects.set(p.id,p);return info(p);
  }
  if(name==='revise_draft'){const p=find(a);revision(p,a);if(p.status==='building')throw Error('Сборка ещё идёт');Object.assign(p,draftInput(a),{status:'draft',revision:p.revision+1,expires:now()+ttl,download:null});return info(p);}
  if(name==='build_installer'){const p=find(a);revision(p,a);if(a.confirm_build!==true)throw Error('Сначала пользователь должен выбрать «Воплотить»');if(p.status==='ready'||p.status==='building')return info(p);if(active)throw Error('Сборщик занят');if(!base)throw Error('Не настроен PUBLIC_BASE_URL');active=true;p.status='building';void run(p);return info(p);}
  if(name==='build_status')return info(find(a));
  throw Error('Неизвестный инструмент');
 }
 const json=(res,code,data)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
 async function body(req){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>400000)throw Error('Request too large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
 const server=http.createServer(async(req,res)=>{
  try{
   const url=new URL(req.url,'http://localhost');const route=url.pathname;
   if(req.method==='GET'&&route==='/health')return json(res,200,{status:'ok',mode:'private-development'});
   if(req.method==='GET'&&route==='/')return json(res,200,{name:'Создатель приложений — Cloud',mode:'private-development',health:'/health'});
   if(req.method==='GET'&&route.startsWith('/download/')){
    const token=route.slice('/download/'.length);
    const p=[...projects.values()].find(x=>x.status==='ready'&&x.expires>now()&&safeEqual(token,x.download));
    if(!p)return json(res,404,{error:'Ссылка недействительна или истекла'});
    const file=path.join(root,p.id,'dist','installer.exe');
    const stat=await fs.stat(file);
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="installer.exe"','Content-Length':stat.size,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});const stream=createReadStream(file);stream.on('error',()=>res.destroy());return stream.pipe(res);
   }
   if(route!=='/mcp')return json(res,404,{error:'Not found'});
   if(req.headers.origin)return json(res,403,{error:'Browser origins not permitted in development'});
   if(!safeEqual(req.headers.authorization,'Bearer '+secret))return json(res,401,{error:'Unauthorized'});
   if(req.method!=='POST'){res.writeHead(405,{'Allow':'POST'});return res.end();}
   if(!(req.headers['content-type']||'').includes('application/json'))return json(res,415,{error:'Use application/json'});
   let m;try{m=await body(req);}catch{return json(res,400,{error:'Invalid JSON or body too large'});}
   if(!m||m.jsonrpc!=='2.0'||typeof m.method!=='string')return json(res,400,{jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});
   if(m.id===undefined){res.writeHead(202);return res.end();}
   let result;
   if(m.method==='initialize'){const v=m.params?.protocolVersion;result={protocolVersion:['2025-03-26','2025-06-18','2025-11-25'].includes(v)?v:'2025-11-25',serverInfo:{name:'desktop-app-builder-cloud',version:'0.1.0'},capabilities:{tools:{}},instructions:'Ответы на русском. После создания предложите 2–3 варианта; только явный выбор «Воплотить» разрешает запуск сборки. «Доработать» означает новую редакцию.'};}
   else if(m.method==='ping')result={};
   else if(m.method==='tools/list')result={tools};
   else if(m.method==='tools/call'){
    try{const data=await call(m.params?.name,m.params?.arguments??{});result={content:[{type:'text',text:JSON.stringify(data)}]};}
    catch(e){result={isError:true,content:[{type:'text',text:e.message}]};}
   }else return json(res,200,{jsonrpc:'2.0',id:m.id,error:{code:-32601,message:'Method not found'}});
   return json(res,200,{jsonrpc:'2.0',id:m.id,result});
  }catch(e){if(!res.headersSent)json(res,500,{error:'Internal server error'});else res.destroy();}
 });
 server.requestTimeout=30000;
 const timer=setInterval(()=>cleanup().catch(()=>{}),60000);timer.unref();server.on('close',()=>clearInterval(timer));
 return server;
}
function defaultBuild(dir){
 return new Promise((resolve,reject)=>{
  const env={PATH:process.env.PATH,HOME:process.env.HOME||'/tmp',LANG:'C.UTF-8',CI:'true',CSC_IDENTITY_AUTO_DISCOVERY:'false'};
  const child=spawn('electron-builder',['--win','nsis','--x64','--publish','never'],{cwd:dir,env,shell:false,stdio:'ignore',timeout:15*60*1000,killSignal:'SIGKILL'});
  child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error('Builder exited with '+code)));
 });
}
module.exports={createApp};
if(require.main===module)createApp().listen(Number(process.env.PORT||10000),'0.0.0.0',()=>console.log('Development server listening'));
