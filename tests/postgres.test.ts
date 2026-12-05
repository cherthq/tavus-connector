import {beforeAll,afterAll,it,expect} from 'vitest';
import {PostgresStore} from '../src/store.js';
import {startPostgres,type TestPostgres} from './helpers/postgres.js';
let pg:TestPostgres;let store:PostgresStore;
beforeAll(async()=>{const result=await startPostgres();if(!result)throw new Error('Postgres 16 required; set TAVUS_TEST_POSTGRES_BIN');pg=result;store=await PostgresStore.connect(pg.url);},20000);
afterAll(async()=>{await store?.close();await pg?.stop();});
it('persists calls across restart and prevents a second process holder',async()=>{
 const c={id:'persisted',bindingId:'binding',terminal:false,state:'uncertain'};
 expect(await store.claimCall(c)).toBe(true);
 await expect(PostgresStore.connect(pg.url)).rejects.toThrow('connector_already_running');
 await store.close();store=await PostgresStore.connect(pg.url);
 expect((await store.get('calls',c.id))?.state).toBe('uncertain');
 expect(await store.claimCall({...c,id:'replacement'})).toBe(false);
 await store.put('calls',{...c,terminal:true});
 expect(await store.claimCall({...c,id:'replacement'})).toBe(true);
 expect(await store.claimCall(c)).toBe(false);
});
