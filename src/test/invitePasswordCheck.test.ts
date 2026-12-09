// @vitest-environment node
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
let db: PGlite;
const ID = '00000000-0000-0000-0000-000000000001';
beforeAll(async () => {
 db = new PGlite();
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
 CREATE TABLE auth.users(id uuid, invited_at timestamptz, encrypted_password text);
 CREATE TABLE auth.identities(user_id uuid, provider text);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid', true),'')::uuid $$;
 INSERT INTO auth.users VALUES ('${ID}', now(), ''); SET test.uid='${ID}';`);
 const file = readdirSync('drizzle/migrations').find(f=>f.endsWith('_invited_user_password_setup_check.sql'))!;
 await db.exec(readFileSync('drizzle/migrations/'+file,'utf8'));
},60000);
afterAll(async()=>{await db?.close();});
const check = async()=> (await db.query<{needed:boolean}>('SELECT public.needs_invite_password_setup() AS needed')).rows[0].needed;
describe('server-verified invite password check',()=>{
 it('requires setup for an invited account with no password',async()=>expect(await check()).toBe(true));
 it('skips Google even if invited and without a password',async()=>{
  await db.exec(`INSERT INTO auth.identities VALUES ('${ID}', 'google')`);
  expect(await check()).toBe(false);
  await db.exec('DELETE FROM auth.identities');
 });
 it('skips accounts with a saved password',async()=>{
  await db.exec("UPDATE auth.users SET encrypted_password='test-only-hash'");
  expect(await check()).toBe(false);
  await db.exec("UPDATE auth.users SET encrypted_password=''");
 });
 it('checks only the current signed-in account',async()=>{
  await db.exec("SET test.uid='00000000-0000-0000-0000-000000000002'");
  expect(await check()).toBe(false);
  await db.exec(`SET test.uid='${ID}'`);
 });
 it('skips accounts that were not invited',async()=>{
  await db.exec('UPDATE auth.users SET invited_at=NULL');
  expect(await check()).toBe(false);
 });
 it('denies anonymous execution',async()=>{
  await db.exec('SET ROLE anon');
  await expect(check()).rejects.toThrow(/permission denied/);
  await db.exec('RESET ROLE');
 });
});
