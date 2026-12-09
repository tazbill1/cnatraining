// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const file = readdirSync("drizzle/migrations").find((name) => name.endsWith("_accept_invitations_on_first_sign_in.sql"))!;
const migration = readFileSync(`drizzle/migrations/${file}`, "utf8");
let db: PGlite;
const first = "2026-12-09T04:00:00.000Z";
const later = "2026-12-10T04:00:00.000Z";
const row = async (email: string) => (await db.query<{ status: string; used_at: Date | null }>(
  "SELECT status, used_at FROM public.invitations WHERE email = $1", [email],
)).rows[0];
const seed = async (email: string, status = "sent", signedIn: string | null = null) => {
  await db.query("INSERT INTO auth.users (email, last_sign_in_at) VALUES ($1, $2)", [email, signedIn]);
  await db.query("INSERT INTO public.invitations (email, status) VALUES ($1, $2)", [email, status]);
};
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (email text PRIMARY KEY, last_sign_in_at timestamptz);
    CREATE TABLE public.invitations (email text PRIMARY KEY, status text NOT NULL, used_at timestamptz);
  `);
  // Pre-existing records let the historical correction exercise real sent rows.
  await seed("historical@example.com", "sent", first);
  await seed("unsigned@example.com");
  await seed("pending@example.com", "pending", first);
  await db.exec(migration);
}, 60_000);
afterAll(async () => { await db?.close(); });

describe("invitation acceptance follows recorded sign-in", () => {
  it("marks the first recorded sign-in accepted and records that time, ignoring signup's old timestamp", async () => {
    await seed("first@example.com", "accepted");
    await db.exec("UPDATE public.invitations SET used_at = '2026-12-01' WHERE email = 'first@example.com'");
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE email = 'first@example.com'", [first]);
    expect(await row("first@example.com")).toEqual({ status: "accepted", used_at: new Date(first) });
  });

  it("keeps the first joining time on later sign-ins and on the invite sender's sent update", async () => {
    await seed("repeat@example.com");
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE email = 'repeat@example.com'", [first]);
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE email = 'repeat@example.com'", [later]);
    await db.exec("UPDATE public.invitations SET status = 'sent', used_at = NULL WHERE email = 'repeat@example.com'");
    expect(await row("repeat@example.com")).toEqual({ status: "accepted", used_at: new Date(first) });
  });

  it("leaves email-sent status unchanged for people who have never signed in", async () => {
    await seed("not-joined@example.com", "accepted");
    await db.exec("UPDATE public.invitations SET status = 'sent' WHERE email = 'not-joined@example.com'");
    expect(await row("not-joined@example.com")).toEqual({ status: "sent", used_at: null });
  });

  it("also protects newly inserted sent invitations for signed-in accounts", async () => {
    await seed("already-joined@example.com", "sent", first);
    expect(await row("already-joined@example.com")).toEqual({ status: "accepted", used_at: new Date(first) });
  });

  it("historical repair changes only sent invitations with a recorded sign-in", async () => {
    const { rows } = await db.query<{ email: string }>(`
      UPDATE public.invitations i SET status = 'accepted', used_at = u.last_sign_in_at
      FROM auth.users u WHERE lower(i.email) = lower(u.email)
      AND i.status = 'sent' AND u.last_sign_in_at IS NOT NULL RETURNING i.email
    `);
    expect(rows).toEqual([{ email: "historical@example.com" }]);
    expect(await row("historical@example.com")).toEqual({ status: "accepted", used_at: new Date(first) });
    expect(await row("unsigned@example.com")).toEqual({ status: "sent", used_at: null });
    expect(await row("pending@example.com")).toEqual({ status: "pending", used_at: null });
  });

  it("matches invitation emails without case sensitivity and only touches that person", async () => {
    await db.exec(`INSERT INTO auth.users (email) VALUES ('CASE@EXAMPLE.COM');
      INSERT INTO public.invitations (email, status) VALUES ('case@example.com', 'sent');`);
    await db.query("UPDATE auth.users SET last_sign_in_at = $1 WHERE email = 'CASE@EXAMPLE.COM'", [first]);
    expect(await row("case@example.com")).toEqual({ status: "accepted", used_at: new Date(first) });
    expect(await row("unsigned@example.com")).toEqual({ status: "sent", used_at: null });
  });
});