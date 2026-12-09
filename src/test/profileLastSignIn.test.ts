// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const file = readdirSync("drizzle/migrations").find((name) => name.endsWith("_profiles_last_sign_in_at.sql"))!;
const migration = readFileSync(`drizzle/migrations/${file}`, "utf8");
let db: PGlite;
const stamp = "2026-01-01T00:00:00.000Z";
const first = "2026-11-05T15:00:00.000Z";
const later = "2026-12-09T04:00:00.000Z";
const profile = async (id: number) => (await db.query<{ last_sign_in_at: Date | null; last_active_at: Date | null; updated_at: Date; full_name: string }>(
  "SELECT last_sign_in_at, last_active_at, updated_at, full_name FROM public.profiles WHERE user_id = $1", [id],
)).rows[0];
const invitations = async () => (await db.query("SELECT email, status FROM public.invitations ORDER BY email")).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id int PRIMARY KEY, last_sign_in_at timestamptz);
    CREATE TABLE public.profiles (user_id int PRIMARY KEY, full_name text NOT NULL DEFAULT '',
      last_active_at timestamptz, updated_at timestamptz NOT NULL DEFAULT '${stamp}');
    CREATE TABLE public.invitations (email text PRIMARY KEY, status text NOT NULL);
    INSERT INTO public.invitations VALUES ('a@example.com', 'sent');
    CREATE FUNCTION public.update_updated_at_column() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;
    CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
    GRANT USAGE ON SCHEMA public TO authenticated, service_role;
    GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated, service_role;
    INSERT INTO auth.users VALUES (1, '${first}'), (2, NULL), (3, NULL);
    INSERT INTO public.profiles (user_id, last_active_at) VALUES (1, '${stamp}'), (2, NULL), (3, NULL);
  `);
  await db.exec(migration);
}, 60_000);
afterAll(async () => { await db?.close(); });

describe("profiles.last_sign_in_at mirrors the login system", () => {
  it("one-time copy fills signed-in people only and changes no other column", async () => {
    expect(await profile(1)).toEqual({ last_sign_in_at: new Date(first), last_active_at: new Date(stamp), updated_at: new Date(stamp), full_name: "" });
    expect((await profile(2)).last_sign_in_at).toBeNull();
    expect((await profile(2)).updated_at).toEqual(new Date(stamp));
  });

  it("copies each new sign-in time for that person only, without touching invitations", async () => {
    const before = await invitations();
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE id = 2", [first]);
    expect((await profile(2)).last_sign_in_at).toEqual(new Date(first));
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE id = 2", [later]);
    expect((await profile(2)).last_sign_in_at).toEqual(new Date(later));
    expect((await profile(2)).last_active_at).toBeNull();
    expect((await profile(3)).last_sign_in_at).toBeNull();
    expect(await invitations()).toEqual(before);
  });

  it.each(["authenticated", "service_role"])("refuses a direct change by %s but still allows other profile edits", async (role) => {
    await db.exec(`SET ROLE ${role}`);
    try {
      await expect(db.query("UPDATE public.profiles SET last_sign_in_at = now() WHERE user_id = 1"))
        .rejects.toThrow(/cannot be changed/);
      await expect(db.query("UPDATE public.profiles SET last_sign_in_at = NULL WHERE user_id = 1"))
        .rejects.toThrow(/cannot be changed/);
      await db.query("UPDATE public.profiles SET full_name = $1 WHERE user_id = 1", [role]);
    } finally { await db.exec("RESET ROLE"); }
    expect(await profile(1)).toMatchObject({ last_sign_in_at: new Date(first), full_name: role });
  });

  it("ignores a value supplied when a profile is created from the app", async () => {
    await db.exec("INSERT INTO auth.users VALUES (4, NULL); SET ROLE authenticated");
    try { await db.exec(`INSERT INTO public.profiles (user_id, last_sign_in_at) VALUES (4, '${later}')`); }
    finally { await db.exec("RESET ROLE"); }
    expect((await profile(4)).last_sign_in_at).toBeNull();
  });
});
