'use strict';
// A caller supplies a trusted, authenticated owner ID, NEVER a user argument.
// All operations execute as a dedicated least-privilege DB role with RLS.
function createStore(pool) {
 const ownerId = owner => {
  if(typeof owner!=='string'||! /^(?:local:[A-Za-z0-9_-]{1,80}|oauth:[a-f0-9]{64})$/.test(owner))throw Error('Invalid authenticated owner');
  return owner;
 };
 async function tx(owner,fn){
  const id=ownerId(owner), client=await pool.connect();
  let discard=false;
  try {
   await client.query('BEGIN');
   await client.query("SELECT set_config('desktop_builder.owner',$1,true)",[id]);
   const result=await fn(client,id);
   await client.query('COMMIT');
   return result;
  }catch(e){try{await client.query('ROLLBACK')}catch{discard=true}throw e}
  finally{client.release(discard)}
 }
 return {
  list: owner=>tx(owner,async(c,o)=>(await c.query('SELECT id,name,language,revision,updated_at FROM desktop_builder.projects WHERE owner_id=$1 ORDER BY updated_at DESC LIMIT 5',[o])).rows),
  get: (owner,id)=>tx(owner,async(c,o)=>(await c.query('SELECT id,name,html,css,js,language,revision FROM desktop_builder.projects WHERE owner_id=$1 AND id=$2',[o,id])).rows[0]||null),
  create: (owner,p)=>tx(owner,async(c,o)=>{
   // Serialize quota checks per owner, including across requests/connections.
   await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',[o]);
   const n=await c.query('SELECT count(*)::int AS count FROM desktop_builder.projects WHERE owner_id=$1',[o]);
   if(n.rows[0].count>=5)throw Error('Project limit reached');
   return (await c.query('INSERT INTO desktop_builder.projects(owner_id,name,html,css,js,language) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,name,language,revision',[o,p.name,p.html,p.css,p.js,p.language])).rows[0];
  }),
  revise: (owner,id,revision,p)=>tx(owner,async(c,o)=>{
   const r=await c.query('UPDATE desktop_builder.projects SET html=$1,css=$2,js=$3,revision=revision+1,updated_at=now() WHERE owner_id=$4 AND id=$5 AND revision=$6 RETURNING id,name,language,revision',[p.html,p.css,p.js,o,id,revision]);
   if(!r.rowCount)throw Error('Project not found or revision changed');return r.rows[0];
  }),
  remove: (owner,id,revision)=>tx(owner,async(c,o)=>(await c.query('DELETE FROM desktop_builder.projects WHERE owner_id=$1 AND id=$2 AND revision=$3',[o,id,revision])).rowCount===1),
  getLanguage: owner=>tx(owner,async(c,o)=>(await c.query('SELECT language FROM desktop_builder.preferences WHERE owner_id=$1',[o])).rows[0]?.language||null),
  setLanguage: (owner,language)=>tx(owner,async(c,o)=>{
   if(!['ru','en'].includes(language))throw Error('Unsupported language');
   await c.query('INSERT INTO desktop_builder.preferences(owner_id,language) VALUES($1,$2) ON CONFLICT(owner_id) DO UPDATE SET language=EXCLUDED.language,updated_at=now()',[o,language]);
   return language;
  })
 }
}
module.exports={createStore};
