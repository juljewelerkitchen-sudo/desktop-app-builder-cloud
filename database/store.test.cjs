'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createStore}=require('./store.cjs');
test('owner context is transaction-local and project queries are parameterized',async()=>{
 const calls=[];let released;
 const pool={connect:async()=>({query:async(sql,params)=>{calls.push({sql,params});return {rows:[],rowCount:0}},release:v=>{released=v}})};
 const store=createStore(pool);
 assert.deepEqual(await store.list('local:alice'),[]);
 assert.equal(calls[0].sql,'BEGIN');
 assert.deepEqual(calls[1].params,['local:alice']);
 assert.ok(calls[1].sql.includes('true'));
 assert.deepEqual(calls[2].params,['local:alice']);
 assert.ok(calls[2].sql.includes('owner_id=$1'));
 assert.equal(calls.at(-1).sql,'COMMIT');assert.equal(released,false);
 await assert.rejects(store.list("invalid'owner"),/Invalid authenticated owner/);
});
test('failed revision rolls back rather than committing',async()=>{
 const calls=[];let released;
 const pool={connect:async()=>({query:async(sql,params)=>{calls.push({sql,params});return {rows:[],rowCount:0}},release:v=>{released=v}})};
 const store=createStore(pool);
 await assert.rejects(store.revise('local:alice','00000000-0000-0000-0000-000000000001',1,{html:"<p>It's data</p>",css:'',js:''}),/Project not found or revision changed/);
 assert.equal(calls.at(-1).sql,'ROLLBACK');
 assert.equal(calls[2].params[0],"<p>It's data</p>");
 assert.equal(calls[2].params[3],'local:alice');
 assert.equal(released,false);
});
