import { Pool, type PoolClient } from 'pg';

export type Collection='setups'|'bindings'|'calls';
export interface RecordValue { id:string; [key:string]:unknown }
export interface Store {
 get<T extends RecordValue>(collection:Collection,id:string):Promise<T|undefined>;
 put<T extends RecordValue>(collection:Collection,value:T):Promise<void>;
 list<T extends RecordValue>(collection:Collection):Promise<T[]>;
 delete(collection:Collection,id:string):Promise<void>;
 /** Atomic global call-id dedupe and one nonterminal call per binding. */
 claimCall<T extends RecordValue>(value:T & {bindingId:string; terminal:boolean}):Promise<boolean>;
 close():Promise<void>;
}
export class MemoryStore implements Store {
 private readonly rows=new Map<Collection,Map<string,RecordValue>>();
 private table(c:Collection){let rows=this.rows.get(c);if(!rows){rows=new Map();this.rows.set(c,rows);}return rows;}
 async get<T extends RecordValue>(c:Collection,id:string){return structuredClone(this.table(c).get(id)) as T|undefined;}
 async put<T extends RecordValue>(c:Collection,v:T){this.table(c).set(v.id,structuredClone(v));}
 async list<T extends RecordValue>(c:Collection){return structuredClone([...this.table(c).values()]) as T[];}
 async delete(c:Collection,id:string){this.table(c).delete(id);}
 async claimCall<T extends RecordValue>(v:T & {bindingId:string;terminal:boolean}){
  if(this.table('calls').has(v.id)||[...this.table('calls').values()].some(row=>row.bindingId===v.bindingId&&row.terminal===false))return false;
  await this.put('calls',v);return true;
 }
 async close(){}
}
export class PostgresStore implements Store {
 private lock:PoolClient|undefined;
 constructor(private readonly pool:Pool){}
 static async connect(url:string){const s=new PostgresStore(new Pool({connectionString:url,max:5}));try{await s.initialize();return s;}catch(error){await s.close();throw error;}}
 private async initialize(){
  // Dedicated session lock prevents overlapping connector processes from stealing relay ownership.
  this.lock=await this.pool.connect();
  const lock=await this.lock.query('SELECT pg_try_advisory_lock(183746, 22941) AS acquired');
  if(!lock.rows[0]?.acquired)throw new Error('connector_already_running');
  await this.pool.query(`CREATE TABLE IF NOT EXISTS tavus_connector_records (
   collection text NOT NULL CHECK (collection IN ('setups','bindings','calls')), id text NOT NULL,
   data jsonb NOT NULL, PRIMARY KEY(collection,id));
   CREATE UNIQUE INDEX IF NOT EXISTS tavus_one_active_call ON tavus_connector_records ((data->>'bindingId'))
   WHERE collection='calls' AND data->>'terminal'='false'`);
 }
 async get<T extends RecordValue>(c:Collection,id:string){const r=await this.pool.query('SELECT data FROM tavus_connector_records WHERE collection=$1 AND id=$2',[c,id]);return r.rows[0]?.data as T|undefined;}
 async put<T extends RecordValue>(c:Collection,v:T){await this.pool.query('INSERT INTO tavus_connector_records(collection,id,data) VALUES($1,$2,$3) ON CONFLICT(collection,id) DO UPDATE SET data=EXCLUDED.data',[c,v.id,JSON.stringify(v)]);}
 async list<T extends RecordValue>(c:Collection){const r=await this.pool.query('SELECT data FROM tavus_connector_records WHERE collection=$1',[c]);return r.rows.map(row=>row.data as T);}
 async delete(c:Collection,id:string){await this.pool.query('DELETE FROM tavus_connector_records WHERE collection=$1 AND id=$2',[c,id]);}
 async claimCall<T extends RecordValue>(v:T & {bindingId:string;terminal:boolean}){const r=await this.pool.query("INSERT INTO tavus_connector_records(collection,id,data) VALUES('calls',$1,$2) ON CONFLICT DO NOTHING RETURNING id",[v.id,JSON.stringify(v)]);return r.rowCount===1;}
 async close(){if(this.lock){try{await this.lock.query('SELECT pg_advisory_unlock(183746,22941)');}finally{this.lock.release();this.lock=undefined;}}await this.pool.end();}
}
/** Serializes mutations for one local owner. Store's call constraints remain authoritative. */
export class Serial {
 private pending=new Map<string,Promise<unknown>>();
 async run<T>(id:string,fn:()=>Promise<T>):Promise<T>{
  const before=this.pending.get(id)??Promise.resolve();
  const work=before.catch(()=>{}).then(fn);this.pending.set(id,work);
  try{return await work;}finally{if(this.pending.get(id)===work)this.pending.delete(id);}
 }
}
