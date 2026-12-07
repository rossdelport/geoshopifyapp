// The admin area (rankwithross.com.au/dash/admin), for Ross only (Ross, 2026-10-15). Who can open it: GEO_ADMIN_EMAILS
// (comma separated), else Ross's email. Everyone else gets "Not found", so the pages don't show they exist.
// Days are Sydney days (Ross is in Australia).

import { createHash, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import db from "../db.server";
import { adminEmails, isAdmin, requireUser, signInCookie } from "./web-auth.server";
import { hashIp } from "./public-form.server";
import { getPlan } from "./plans";

export const ADMIN_TZ = "Australia/Sydney";

// Who is an admin lives with the sign-in code (the agency hub's pages ask too); kept here for the admin pages.
export { adminEmails, isAdmin };

export async function requireAdmin(request: Request) {
  const user = await requireUser(request);
  if (!isAdmin(user.email)) throw new Response("Not found", { status: 404 });
  return user;
}

// The admin password (Ross, 4 Nov 2026: "password protected not link protected"): rankwithross.com.au/admin asks for
// GEO_ADMIN_PASSWORD (a Railway variable, never in the code) and signs the browser in as the first admin email for 30
// days. With no password set, the page says to use an email link. Wrong tries are limited (kept in memory: a deploy
// starts again): 5 per visitor in 15 minutes, 50 an hour from everyone together.
export const adminPassword = () => (process.env.GEO_ADMIN_PASSWORD ?? "").trim();

export const PASSWORD_ERRORS = {
  off: "The admin password isn’t set up yet. Please sign in with an email link.",
  wrong: "That’s not the password. Please try again.",
  tooMany: "Too many wrong tries. Please wait 15 minutes, or sign in with an email link.",
};

const wrongTries = new Map<string, number[]>(); // scrambled IP -> when
let wrongAll: number[] = [];
const sha = (s: string) => createHash("sha256").update(s).digest();

/**
 * Is this the admin password? Wrong tries count towards the limits above. Also used by Ross's Chrome extension, which
 * sends the password with each request (routes/api.ext.tsx).
 */
export function checkAdminPassword(raw: unknown, ip: string | null, now = Date.now()): { ok: true } | { ok: false; error: string } {
  const password = adminPassword();
  if (!password) return { ok: false, error: PASSWORD_ERRORS.off };
  const who = hashIp(ip);
  const mine = (wrongTries.get(who) ?? []).filter((t) => t > now - 15 * 60_000);
  wrongAll = wrongAll.filter((t) => t > now - 3_600_000);
  if (mine.length >= 5 || wrongAll.length >= 50) return { ok: false, error: PASSWORD_ERRORS.tooMany };
  if (!timingSafeEqual(sha(String(raw ?? "").trim()), sha(password))) {
    wrongTries.set(who, [...mine, now]);
    wrongAll.push(now);
    return { ok: false, error: PASSWORD_ERRORS.wrong };
  }
  wrongTries.delete(who);
  return { ok: true };
}

export async function passwordSignIn(raw: unknown, ip: string | null, now = Date.now()): Promise<{ ok: true; setCookie: string } | { ok: false; error: string }> {
  const out = checkAdminPassword(raw, ip, now);
  if (!out.ok) return out;
  return { ok: true, setCookie: await signInCookie(adminEmails()[0]) };
}

/**
 * Today in Sydney as YYYY-MM-DD, or the calendar day `offset` days before it. The offset is taken off the Sydney
 * date, not the clock: taking 13 x 24 hours off the clock lands a day early for a week after the clocks change
 * (found 16 Oct 2026, just after midnight Sydney, when "14 days" showed 15).
 */
export function sydneyDay(offset = 0, now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: ADMIN_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  if (!offset) return today;
  return new Date(Date.parse(`${today}T00:00:00Z`) - offset * 86_400_000).toISOString().slice(0, 10);
}

const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s).toISOString().slice(0, 10) === s;

/** The days asked for (?from=&to=), defaulting to the last 14 days; at most a year, from never after to. */
export function dayRange(url: URL, now = new Date()): { from: string; to: string } {
  let from = url.searchParams.get("from");
  let to = url.searchParams.get("to");
  if (!isDay(to)) to = sydneyDay(0, now);
  if (!isDay(from)) from = sydneyDay(13, now);
  if (from > to) [from, to] = [to, from];
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) from = new Date(Date.parse(to) - 366 * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

/** Every day from `from` to `to`, inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

const localDay = Prisma.sql`(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${ADMIN_TZ})::date`;

export type Provider = "treg" | "anthropic" | "other";
const providerOf = (p: string): Provider => (p === "treg" || p === "anthropic" ? p : "other");

/** Spend per day and provider, with totals, the stores and the jobs that cost the most. */
export async function usage(from: string, to: string) {
  const range = Prisma.sql`${localDay} BETWEEN ${from}::date AND ${to}::date`;
  const [byDay, byShop, byUse] = await Promise.all([
    db.$queryRaw<{ day: string; provider: string; usd: number; calls: number }[]>`
      SELECT to_char(${localDay}, 'YYYY-MM-DD') AS day, provider, SUM(usd)::float AS usd, COUNT(*)::int AS calls
      FROM "ApiCost" WHERE ${range} GROUP BY 1, 2 ORDER BY 1`,
    // The stores that cost the most, with their names in the same query.
    db.$queryRaw<{ shopId: string | null; usd: number; name: string | null; primaryDomain: string | null; domain: string | null }[]>`
      SELECT t."shopId", t.usd, s.name, s."primaryDomain", s.domain
      FROM (SELECT "shopId", SUM(usd)::float AS usd FROM "ApiCost" WHERE ${range} GROUP BY 1 ORDER BY 2 DESC LIMIT 15) t
      LEFT JOIN "Shop" s ON s.id = t."shopId"
      ORDER BY t.usd DESC`,
    db.$queryRaw<{ provider: string; use: string; usd: number; calls: number }[]>`
      SELECT provider, split_part(endpoint, ':', 1) AS use, SUM(usd)::float AS usd, COUNT(*)::int AS calls
      FROM "ApiCost" WHERE ${range} GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 15`,
  ]);
  const days = daysBetween(from, to).map((day) => {
    const row = { day, treg: 0, anthropic: 0, other: 0, calls: 0 };
    for (const r of byDay.filter((x) => x.day === day)) {
      row[providerOf(r.provider)] += r.usd;
      row.calls += r.calls;
    }
    return { ...row, total: row.treg + row.anthropic + row.other };
  });
  const sum = (k: "treg" | "anthropic" | "other" | "total") => days.reduce((a, d) => a + d[k], 0);
  return {
    days,
    totals: { treg: sum("treg"), anthropic: sum("anthropic"), other: sum("other"), total: sum("total"), calls: days.reduce((a, d) => a + d.calls, 0) },
    byShop: byShop.map((s) => ({
      name: s.domain ? s.name || s.primaryDomain || s.domain : s.shopId ? "Deleted store" : "Website (free checks, waitlist)",
      usd: s.usd,
    })),
    byUse: byUse.map((u) => ({ provider: providerOf(u.provider), use: u.use, usd: u.usd, calls: u.calls })),
  };
}

export const SETUP_STEPS = ["Store added", "First AI check done", "Tracking code working", "Found a writer or wrote a pitch", "Replied on Reddit"];

/** Every account and store: plan, AI score, how far through setup, and spend this month. */
export async function usersTable() {
  const monthFrom = `${sydneyDay().slice(0, 8)}01`; // the Sydney month, like the Overview and Usage tabs
  const [users, shops, snaps, writers, pitches, replies, spend] = await Promise.all([
    db.user.findMany({ orderBy: { createdAt: "desc" }, select: { id: true, email: true, createdAt: true, lastLoginAt: true } }),
    db.shop.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, userId: true, email: true, name: true, primaryDomain: true, domain: true, source: true, plan: true, onboarding: true, pixelId: true, createdAt: true },
    }),
    db.$queryRaw<{ shopId: string; score: number }[]>`
      SELECT DISTINCT ON ("shopId") "shopId", score FROM "VisibilitySnapshot" ORDER BY "shopId", date DESC`,
    db.siteWriter.groupBy({ by: ["shopId"], _count: true }),
    db.outreachTarget.groupBy({ by: ["shopId"], where: { pitch: { not: null } }, _count: true }),
    db.redditThread.groupBy({ by: ["shopId"], where: { status: "replied" }, _count: true }),
    db.$queryRaw<{ shopId: string | null; usd: number }[]>`
      SELECT "shopId", SUM(usd)::float AS usd FROM "ApiCost" WHERE ${localDay} >= ${monthFrom}::date GROUP BY 1`,
  ]);
  const userById = new Map(users.map((u) => [u.id, u]));
  const counted = (list: { shopId: string | null }[]) => new Set(list.map((x) => x.shopId));
  const [hasWriter, hasPitch, hasReply] = [counted(writers), counted(pitches), counted(replies)];
  const scoreBy = new Map(snaps.map((x) => [x.shopId, x.score]));
  const spendBy = new Map(spend.map((x) => [x.shopId, x.usd ?? 0]));
  const rows = shops.map((s) => {
    const user = s.userId ? userById.get(s.userId) : undefined;
    const steps = [true, s.onboarding === "done", Boolean(s.pixelId), hasWriter.has(s.id) || hasPitch.has(s.id), hasReply.has(s.id)];
    const score = scoreBy.get(s.id);
    return {
      key: s.id,
      shopId: s.id as string | null,
      // A client store added in the agency hub has no login of its own.
      email: user?.email ?? s.email ?? (s.source === "web" ? "(added in the hub, no login)" : "(installed from Shopify)"),
      store: s.name || s.primaryDomain || s.domain,
      host: s.primaryDomain || s.domain,
      source: s.source,
      plan: getPlan(s.plan).name,
      score: score !== undefined ? Math.round(score) : null,
      steps,
      setupStage: s.onboarding,
      joined: (user?.createdAt ?? s.createdAt).toISOString(),
      lastLogin: user?.lastLoginAt?.toISOString() ?? null,
      spend: spendBy.get(s.id) ?? 0,
    };
  });
  const withStore = new Set(shops.map((s) => s.userId));
  for (const u of users.filter((u) => !withStore.has(u.id))) {
    rows.push({
      key: u.id,
      shopId: null,
      email: u.email,
      store: "No store yet",
      host: "",
      source: "web",
      plan: "None",
      score: null,
      steps: [false, false, false, false, false],
      setupStage: "none",
      joined: u.createdAt.toISOString(),
      lastLogin: u.lastLoginAt?.toISOString() ?? null,
      spend: 0,
    });
  }
  return rows.sort((a, b) => b.joined.localeCompare(a.joined));
}

/** The headline numbers and what needs looking at. */
export async function overview(now = new Date()) {
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const today = sydneyDay(0, now);
  const monthFrom = `${today.slice(0, 8)}01`;
  const [users, newUsers, shops, ready, byPlan, waitlist, newWaitlist, failed, flags, stuck, month, day, overCap] = await Promise.all([
    db.user.count(),
    db.user.count({ where: { createdAt: { gte: weekAgo } } }),
    db.shop.count({ where: { status: "installed" } }),
    db.shop.count({ where: { status: "installed", onboarding: "done" } }),
    db.shop.groupBy({ by: ["plan"], where: { status: "installed" }, _count: true }),
    db.waitlistSignup.count(),
    db.waitlistSignup.count({ where: { createdAt: { gte: weekAgo } } }),
    db.job.count({ where: { status: "failed", updatedAt: { gte: dayAgo } } }),
    db.supportFlag.count({ where: { status: "open" } }),
    db.shop.findMany({
      where: { status: "installed", onboarding: { not: "done" }, createdAt: { lt: new Date(now.getTime() - 3_600_000) } },
      select: { name: true, primaryDomain: true, domain: true, onboarding: true, createdAt: true },
      take: 10,
    }),
    usage(monthFrom, today),
    usage(today, today),
    db.shop.findMany({ where: { costAlertedAt: { gte: new Date(`${monthFrom}T00:00:00Z`) } }, select: { name: true, domain: true, costThisMonth: true }, take: 10 }),
  ]);
  const paid = byPlan.filter((p) => p.plan !== "free").reduce((a, p) => a + p._count, 0);
  return {
    users,
    newUsers,
    shops,
    ready,
    paid,
    plans: byPlan.map((p) => ({ plan: getPlan(p.plan).name, count: p._count })),
    waitlist,
    newWaitlist,
    failed,
    flags,
    spendMonth: month.totals,
    spendToday: day.totals,
    stuck: stuck.map((s) => ({ store: s.name || s.primaryDomain || s.domain, stage: s.onboarding, since: s.createdAt.toISOString() })),
    overCap: overCap.map((s) => ({ store: s.name || s.domain, usd: s.costThisMonth })),
  };
}
