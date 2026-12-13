// The free Tradie Growth Score at rankwithross.com.au/free-scan (Ross's brief, 13 Dec 2026), server side. It is built on
// the free Google Maps check (lib/heatmap.server.ts), so finding the business, saving the person, the "Which one is
// yours?" and suburb questions, the 49-spot map and every limit there (per visitor, per phone, per day, US$ per day) are
// the same code. On top of that, one `freescan.run` job per person does the other three parts while the map runs:
//
// - Website and follow-up: their Google profile's website (Google Maps by the business's id, Litescrape, US$0.00015),
//   opened like a phone would (safeFetch: public addresses only, redirects checked, 10 s, 2 MB), plus their own two
//   answers (a text back after a missed call, following up quotes).
// - Reviews: their stars and reviews against the businesses Google Maps shows first for the same search in the middle of
//   their map (one Google Maps search, US$0.002).
// - AI answers: ChatGPT, Gemini and Google's AI asked two questions about their trade and suburb (about US$0.02, names
//   read by Claude's fast model when it is set up).
//
// Ross gets one email per person: when the checks finish, or 10 minutes after they started if they never picked a
// business (the map check's own emails are skipped for these rows). When GoHighLevel is switched on (FREE_SCAN_CRM=on
// with GHL_TOKEN and GHL_LOCATION_ID) the person is also sent there. Nothing here is in a link: the page holds a
// private token for its scan.

import { randomBytes } from "node:crypto";
import { Prisma, type FreeScan, type HeatmapCheck } from "@prisma/client";
import db from "../db.server";
import { env, isProd } from "./env.server";
import { registerJob, enqueue, MAX_ATTEMPTS } from "./jobs.server";
import { emailConfigured, sendEmail } from "./email.server";
import { tregCall, askEngine } from "./treg.server";
import { safeFetch } from "./check.server";
import { pickBusiness, startCheck, type StartResult } from "./heatmap.server";
import { SUBURB_ENDPOINT } from "./heatmap";
import { mapList } from "./extension.server";
import { sameBusiness } from "./extension";
import { cleanWebsite, namesIn } from "./extension-tools.server";
import { AI_ENGINES, AI_ENGINE_LABELS, aiQuestion, isNamed, namedInText } from "./extension-tools";
import { adName, type AdTags } from "./book-stats";
import { SITE } from "./tools/site";
import {
  FREE_SCAN_CONSENT,
  FREE_SCAN_ERRORS,
  MARKETING_CONSENT,
  cleanMobile,
  parseProfileFacts,
  pillarLine,
  publicScan,
  readSite,
  scoreScan,
  partsOf,
  showMobile,
  suburbOf,
  type AiAnswer,
  type AiPart,
  type Answer,
  type Answers,
  type PeersPart,
  type ProfilePart,
  type PublicScan,
  type WebsitePart,
} from "./free-scan";

const MINUTE = 60_000;
const NOTICE_AFTER_MS = 10 * MINUTE; // Ross hears about someone who never picked a business after this long
const KEYWORD_WAIT_MS = 4 * MINUTE; // the map picks the search word as it starts; it may wait behind other maps
const MAP_WAIT_MS = 6 * MINUTE; // after this the checks finish without the map (the page says so)
const POLL_MS = 3_000;

type ScanWithMap = FreeScan & { heatmap: HeatmapCheck };
export type ScanReply = (StartResult & { token?: string }) | { ok: true; scan: PublicScan } | { ok: false; error: string };
type Out = { status: number; result: ScanReply };

const newToken = () => randomBytes(18).toString("base64url");
const goodToken = (t: unknown): t is string => typeof t === "string" && /^[\w-]{20,40}$/.test(t);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- The form ----------

export interface ScanInput {
  firstName: unknown;
  mobile: unknown;
  business: unknown;
  cid?: unknown;
  asked?: unknown;
  timeZone?: unknown;
  suburb?: unknown;
  marketing?: unknown;
  honeypot?: string | null;
  ad: AdTags;
  ip: string | null;
}

/** "Check my business for free": the map check's own start (saves them, finds the business, limits), then our scan. */
export async function startScan(input: ScanInput, now = new Date()): Promise<Out> {
  const mobile = cleanMobile(input.mobile);
  if (!mobile) return { status: 422, result: { ok: false, error: FREE_SCAN_ERRORS.mobile, field: "phone" } };
  const out = await startCheck(
    {
      firstName: input.firstName,
      phone: mobile,
      business: input.business,
      cid: input.cid,
      asked: input.asked,
      timeZone: input.timeZone,
      suburb: input.suburb,
      honeypot: input.honeypot,
      ad: input.ad,
      ip: input.ip,
      consent: FREE_SCAN_CONSENT,
    },
    now,
  );
  if (!out.result.ok) return out;
  const marketing = input.marketing === "yes";
  // One scan per map check: someone fixing a spelling or giving their suburb keeps the same row (and token).
  const scan = await db.freeScan.upsert({
    where: { heatmapId: out.result.id },
    create: { heatmapId: out.result.id, token: newToken(), mobile, marketingOk: marketing, marketingText: marketing ? MARKETING_CONSENT : null },
    update: { marketingOk: marketing, marketingText: marketing ? MARKETING_CONSENT : null },
  });
  await afterStart(scan.id, out.result.state, now);
  return { status: out.status, result: { ...out.result, token: scan.token } };
}

/** "Which one is yours?": they tapped one of the businesses Google found. */
export async function pickForScan(token: unknown, cid: unknown, now = new Date()): Promise<Out> {
  const scan = goodToken(token) ? await db.freeScan.findUnique({ where: { token } }) : null;
  if (!scan) return { status: 404, result: { ok: false, error: FREE_SCAN_ERRORS.gone } };
  const out = await pickBusiness(scan.heatmapId, cid, now);
  if (out.result.ok) await afterStart(scan.id, out.result.state, now);
  return { status: out.status, result: out.result.ok ? { ...out.result, token: scan.token } : out.result };
}

async function afterStart(scanId: string, state: string, now: Date) {
  await enqueue("freescan.notice", { id: scanId }, { runAfter: new Date(now.getTime() + NOTICE_AFTER_MS), dedupeKey: `freescan-notice:${scanId}` });
  if (state === "running") await enqueue("freescan.run", { id: scanId }, { dedupeKey: `freescan:${scanId}` });
  // Today's map limit was reached: no checks run, and Ross hears now so he can run it himself.
  if (state === "capped") {
    void sendScanNotice(scanId, "capped").catch((err) => console.error("[free-scan] could not email Ross:", (err as Error).message));
    await queueCrm(scanId, "capped");
  }
}

/** Their scan as the page shows it. Also keeps the saved score in step with what the page shows. */
export async function scanStatus(token: unknown): Promise<Out> {
  const scan = goodToken(token) ? await db.freeScan.findUnique({ where: { token }, include: { heatmap: true } }) : null;
  if (!scan) return { status: 404, result: { ok: false, error: FREE_SCAN_ERRORS.gone } };
  const view = publicScan(scan, scan.heatmap);
  if (view.result) await keepScore(scan).catch((err) => console.error("[free-scan] could not save the score:", (err as Error).message));
  return { status: 200, result: { ok: true, scan: view } };
}

const isAnswer = (v: unknown): v is Answer => v === "yes" || v === "no";

/** Their own answers: a text back after a missed call, and following up quotes. They can change them. */
export async function saveAnswers(token: unknown, missedCall: unknown, quoteFollowUp: unknown): Promise<Out> {
  const scan = goodToken(token) ? await db.freeScan.findUnique({ where: { token } }) : null;
  if (!scan) return { status: 404, result: { ok: false, error: FREE_SCAN_ERRORS.gone } };
  const had = (scan.answers ?? {}) as Answers;
  const answers: Answers = {
    missedCall: isAnswer(missedCall) ? missedCall : had.missedCall ?? null,
    quoteFollowUp: isAnswer(quoteFollowUp) ? quoteFollowUp : had.quoteFollowUp ?? null,
  };
  await db.freeScan.update({ where: { id: scan.id }, data: { answers: answers as Prisma.InputJsonValue } });
  return scanStatus(token);
}

/** The page's steps after the score, once each: pressed play on the video, pressed "Book a call". */
export async function markStep(token: unknown, step: unknown, now = new Date()): Promise<void> {
  if (!goodToken(token) || (step !== "video" && step !== "book")) return;
  const field = step === "video" ? "videoAt" : "bookClickAt";
  await db.freeScan.updateMany({ where: { token, [field]: null }, data: { [field]: now } });
}

/** A call booked through /book with this scan's map (lib/booking.server.ts). */
export async function markBooked(heatmapId: string, now = new Date()): Promise<void> {
  await db.freeScan.updateMany({ where: { heatmapId, bookedAt: null }, data: { bookedAt: now } });
}

/** Save the score when it first shows, or when it changes (their answers came later, or the map finished last). */
async function keepScore(scan: ScanWithMap) {
  const result = scoreScan(partsOf(scan, scan.heatmap));
  if (scan.scoredAt && scan.score === result.total && scan.scoreVersion === result.version && JSON.stringify(scan.pillars) === JSON.stringify(result.pillars)) return;
  await db.freeScan.update({
    where: { id: scan.id },
    data: { score: result.total, pillars: result.pillars as unknown as Prisma.InputJsonValue, scoreVersion: result.version, scoredAt: new Date() },
  });
}

// ---------- The checks ----------

/** Their Google profile by the business's id: the website, phone, stars and reviews Google shows. */
async function readProfile(cid: string | null): Promise<ProfilePart> {
  if (!cid) return { ok: false };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await tregCall(SUBURB_ENDPOINT, { method: "GET", query: { data_cid: cid, gl: "au", hl: "en" }, timeoutMs: 20_000, shopId: null });
      const part = parseProfileFacts(raw);
      if (part.ok) return part;
    } catch (err) {
      if (attempt) console.warn("[free-scan] could not read the Google profile:", (err as Error).message);
    }
  }
  return { ok: false };
}

/** Their website as a phone would open it. Only public addresses, redirects checked, 10 seconds and 2 MB at most. */
export async function checkWebsite(profile: ProfilePart): Promise<WebsitePart> {
  if (!profile.ok) return { state: "failed", url: null };
  const url = cleanWebsite(profile.website);
  if (!profile.website) return { state: "none" };
  if (!url) return { state: "failed", url: profile.website };
  try {
    const home = await safeFetch(url);
    if (home.status < 200 || home.status >= 400 || !home.text) return { state: "failed", url };
    return { state: "ok", url: home.url, ...readSite(home.text) };
  } catch {
    return { state: "failed", url };
  }
}

/** The reviews of the other businesses Google Maps shows first for the same search, from the middle of their map. */
async function readPeers(map: HeatmapCheck): Promise<PeersPart> {
  if (!map.keyword || map.lat === null || map.lng === null) return { state: "failed" };
  const list = await mapList(map.keyword, { lat: map.lat, lng: map.lng });
  if (!list) return { state: "failed" };
  const others = list.filter((p) => !sameBusiness(p, { cid: map.cid, placeId: map.placeId })).slice(0, 10);
  return { state: "ok", keyword: map.keyword, counts: others.map((p) => p.reviews) };
}

/** The questions the AI tools are asked: unbranded, the trade and the suburb only. */
export const aiQuestions = (trade: string, place: string) => [aiQuestion(trade, place), `who is a good ${trade.trim()} near ${place.trim()}?`];

/** ChatGPT, Gemini and Google's AI, each asked the questions. Does any answer name the business? */
async function askAi(map: HeatmapCheck): Promise<AiPart> {
  const place = suburbOf(map.address) ?? map.suburb;
  if (!map.keyword || !map.business) return { state: "failed", why: "No search word." };
  if (!place) return { state: "failed", why: "We didn’t know the suburb." };
  const asks = aiQuestions(map.keyword, place).flatMap((question) => AI_ENGINES.map((engine) => ({ engine, question })));
  const got = await Promise.allSettled(asks.map((a) => askEngine(a.engine, a.question, "AU")));
  if (got.every((g) => g.status === "rejected")) return { state: "failed", why: "The AI tools didn’t answer." };
  const texts = got.flatMap((g, i) => (g.status === "fulfilled" && g.value.text ? [{ id: String(i), text: g.value.text }] : []));
  const names = await namesIn(texts);
  const answers: AiAnswer[] = asks.map((a, i) => {
    const g = got[i];
    const answer = g.status === "fulfilled" ? g.value : null;
    const list = names?.get(String(i)) ?? [];
    return {
      engine: a.engine,
      label: AI_ENGINE_LABELS[a.engine],
      question: a.question,
      answered: Boolean(answer),
      none: Boolean(answer && (answer.empty || !answer.text)),
      named: isNamed(list, map.business!) !== null || Boolean(answer?.text && namedInText(answer.text, map.business!)),
      names: list.slice(0, 5),
    };
  });
  return { state: "ok", keyword: map.keyword, place, answers };
}

/** The map check, once it has its search word and its middle (or null when it never will: failed or today's limit). */
async function mapReady(heatmapId: string, until: number): Promise<HeatmapCheck | null> {
  for (;;) {
    const map = await db.heatmapCheck.findUnique({ where: { id: heatmapId } });
    if (!map || map.status === "capped" || map.status === "failed") return null;
    if (map.keyword && map.lat !== null && map.lng !== null && (map.status === "running" || map.status === "done")) return map;
    if (Date.now() > until) return null;
    await wait(POLL_MS);
  }
}

async function mapFinished(heatmapId: string, until: number) {
  for (;;) {
    const map = await db.heatmapCheck.findUnique({ where: { id: heatmapId }, select: { status: true } });
    if (!map || !["queued", "running"].includes(map.status) || Date.now() > until) return;
    await wait(POLL_MS);
  }
}

const save = (id: string, data: Prisma.FreeScanUpdateInput) => db.freeScan.update({ where: { id }, data });
const json = (v: unknown) => v as Prisma.InputJsonValue;

/** The `freescan.run` job: each part is saved as it finishes, so a retry only does what's missing. */
export async function runScan(id: string): Promise<void> {
  const scan = await db.freeScan.findUnique({ where: { id }, include: { heatmap: true } });
  if (!scan || scan.finishedAt) return;
  const started = Date.now();
  if (!scan.startedAt) await save(id, { startedAt: new Date() });

  const site = scan.website
    ? null
    : (async () => {
        const profile = scan.profile ? (scan.profile as unknown as ProfilePart) : await readProfile(scan.heatmap.cid);
        if (!scan.profile) await save(id, { profile: json(profile) });
        await save(id, { website: json(await checkWebsite(profile)) });
      })();
  const nearby =
    scan.peers && scan.ai
      ? null
      : (async () => {
          const map = await mapReady(scan.heatmapId, started + KEYWORD_WAIT_MS);
          const why = "The Google Maps check didn’t start.";
          await Promise.all([
            scan.peers ? null : (map ? readPeers(map) : Promise.resolve<PeersPart>({ state: "failed" })).then((p) => save(id, { peers: json(p) })),
            scan.ai ? null : (map ? askAi(map) : Promise.resolve<AiPart>({ state: "failed", why })).then((a) => save(id, { ai: json(a) })),
          ]);
        })();
  await Promise.all([site, nearby]);
  await mapFinished(scan.heatmapId, started + MAP_WAIT_MS);
  await finishScan(id);
}

/** Every part has an answer: save the score, tell Ross, and send them to the customer system when it's on. */
async function finishScan(id: string, partsMissing: Prisma.FreeScanUpdateInput = {}) {
  await save(id, { ...partsMissing, finishedAt: new Date() });
  const scan = await db.freeScan.findUnique({ where: { id }, include: { heatmap: true } });
  if (!scan) return;
  await keepScore(scan);
  await sendScanNotice(id, "result").catch((err) => console.error("[free-scan] could not email Ross:", (err as Error).message));
  await queueCrm(id, "result");
}

registerJob("freescan.run", async (job) => {
  const id = String((job.payload as { id?: unknown } | null)?.id ?? "");
  try {
    await runScan(id);
  } catch (err) {
    // The last try: whatever is still missing couldn't be checked, so the page shows what we have.
    if (job.attempts < MAX_ATTEMPTS) throw err;
    const scan = await db.freeScan.findUnique({ where: { id } });
    if (!scan || scan.finishedAt) return;
    await finishScan(id, {
      ...(scan.profile ? {} : { profile: json({ ok: false }) }),
      ...(scan.website ? {} : { website: json({ state: "failed", url: null }) }),
      ...(scan.peers ? {} : { peers: json({ state: "failed" }) }),
      ...(scan.ai ? {} : { ai: json({ state: "failed", why: "The check stopped." }) }),
    });
  }
});

// ---------- Ross's email ----------

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const perth = (d: Date) => d.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" });

/** The one email Ross gets about a person. Exported for the tests. */
export function scanNoticeEmail(scan: ScanWithMap): { subject: string; html: string } {
  const map = scan.heatmap;
  const view = publicScan(scan, map);
  const result = scoreScan(partsOf(scan, map));
  const who = map.business ?? `“${map.query}”`;
  const subject =
    view.status === "waiting"
      ? `Free scan: ${map.firstName} didn't pick a business (“${map.query}”)`
      : view.status === "capped"
        ? `Free scan waiting for you: ${map.firstName}, ${who}`
        : result.total !== null
          ? `Free scan: ${map.firstName} from ${who} scored ${result.total}/100`
          : `Free scan: ${map.firstName} from ${who} (partly checked)`;
  const answers = (scan.answers ?? {}) as Answers;
  const said = (a: Answer | null | undefined, yes: string, no: string) => (a === "yes" ? yes : a === "no" ? no : "didn't answer");
  const lines = [
    `<p><b>Call:</b> ${esc(map.firstName)}, <a href="tel:${esc(scan.mobile)}">${esc(showMobile(scan.mobile))}</a></p>`,
    map.business ? `<p><b>Business:</b> ${esc(map.business)}${map.address ? `, ${esc(map.address)}` : " (no street address on Google)"}${map.category ? `, ${esc(map.category)}` : ""}</p>` : `<p><b>They typed:</b> ${esc(map.query)}</p>`,
    view.status === "capped" ? "<p>Today's limit for free map checks was reached, so no checks ran. They were told you will send their results. Run their map in Admin, Map checks.</p>" : "",
    view.status === "waiting" ? "<p>They typed their details but did not pick their business, so no checks ran.</p>" : "",
    view.status !== "waiting" && view.status !== "capped" ? `<p><b>Score:</b> ${result.total !== null ? `${result.total}/100` : "not complete"}<br>${result.pillars.map((p) => esc(pillarLine(p))).join("<br>")}</p>` : "",
    view.status !== "waiting" && view.status !== "capped" && result.next ? `<p><b>Biggest gap:</b> ${esc(result.next.label)}. ${esc(result.next.fix)}</p>` : "",
    `<p><b>They said:</b> text back after a missed call: ${said(answers.missedCall, "yes", "no")}; quotes followed up: ${said(answers.quoteFollowUp, "always", "not always")}.</p>`,
    map.keyword ? `<p><b>Search word:</b> ${esc(map.keyword)}</p>` : "",
    map.business && ["running", "done", "failed"].includes(map.status) ? `<p><a href="${SITE}/visibility?r=${map.id}">Open their Google Maps check</a></p>` : "",
    `<p><b>Texts with offers:</b> ${scan.marketingOk ? "yes, they ticked the box" : "no (only about their results)"}</p>`,
    `<p><b>Came from:</b> ${esc(adName(map))}</p>`,
    scan.bookedAt ? "<p>They booked a call: the booking email has the time.</p>" : view.status === "done" ? "<p>If they book a call, a second email gives you the day and time.</p>" : "",
    `<p style="color:#666">${esc(perth(scan.createdAt))}, Perth time. Everyone is also in <a href="${SITE}/dash/admin/maps">Admin, Map checks</a>.</p>`,
  ];
  return { subject, html: lines.filter(Boolean).join("\n") };
}

/**
 * Email Ross about a person. "waiting" (never picked a business) and "capped" go only if he hasn't heard yet; "result"
 * goes once when the checks finish (a person who came back after the 10-minute email still gets their score to him).
 * Throws when the email could not be sent.
 */
export async function sendScanNotice(id: string, kind: "waiting" | "capped" | "result"): Promise<void> {
  const scan = await db.freeScan.findUnique({ where: { id }, include: { heatmap: true } });
  if (!scan || (kind !== "result" && scan.emailedAt)) return;
  if (!env.alertEmail || !emailConfigured()) {
    console.warn(`[free-scan] no email sent about ${id}: GEO_ALERT_EMAIL or the email sender isn't set`);
    return;
  }
  const { subject, html } = scanNoticeEmail(scan);
  await sendEmail([env.alertEmail], subject, html, undefined, `freescan:${id}:${kind}`);
  await save(id, { emailedAt: new Date() });
}

// Ten minutes after they started: someone who never picked their business is emailed now. A scan that started emails
// Ross itself when its checks finish.
registerJob("freescan.notice", async (job) => {
  const id = String((job.payload as { id?: unknown } | null)?.id ?? "");
  const scan = await db.freeScan.findUnique({ where: { id }, include: { heatmap: { select: { status: true } } } });
  if (!scan || scan.emailedAt || !["finding", "nomatch", "pick"].includes(scan.heatmap.status)) return;
  await sendScanNotice(id, "waiting");
  await queueCrm(id, "waiting");
});

// ---------- GoHighLevel (switched off until Ross says which location) ----------

const GHL_API = "https://services.leadconnectorhq.com";
// Checked in GoHighLevel's API docs on 13 Dec 2026 (Upsert Contact): POST /contacts/upsert, a Private Integration token
// with contacts.write, header Version v3. Not tried against a real account yet.
const GHL_VERSION = process.env.GHL_API_VERSION || "v3";

/** On only when Ross has set it up, and never in development or tests. */
export const crmOn = () => process.env.FREE_SCAN_CRM === "on" && Boolean(process.env.GHL_TOKEN && process.env.GHL_LOCATION_ID) && isProd;

type CrmKind = "waiting" | "capped" | "result";
/** Each moment Ross is emailed about a person is sent to GoHighLevel once (a person who comes back gets their score added). */
async function queueCrm(id: string, kind: CrmKind) {
  if (crmOn()) await enqueue("freescan.crm", { id, kind }, { dedupeKey: `freescan-crm:${id}:${kind}` });
}

async function ghl(path: string, body: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${GHL_API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GHL_TOKEN}`, Version: GHL_VERSION, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GoHighLevel ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

/**
 * One contact per mobile (GoHighLevel's upsert matches the number), then tags and a note with what Ross's email says.
 * Tags are added, never replaced, so a contact Ross already has keeps theirs. Retried by the job queue (4 tries); the
 * scan and the page never wait for it.
 */
export async function syncToCrm(id: string, kind: CrmKind = "result"): Promise<void> {
  if (!crmOn()) return;
  const scan = await db.freeScan.findUnique({ where: { id }, include: { heatmap: true } });
  if (!scan) return;
  const map = scan.heatmap;
  try {
    const out = await ghl("/contacts/upsert", {
      locationId: process.env.GHL_LOCATION_ID,
      firstName: map.firstName,
      phone: scan.mobile,
      companyName: map.business ?? map.query,
      source: "Rank with Ross free scan",
    });
    const contactId = String((out.contact as { id?: unknown } | undefined)?.id ?? "");
    if (!contactId) throw new Error("GoHighLevel gave no contact id");
    await ghl(`/contacts/${contactId}/tags`, { tags: ["free-scan", ...(kind === "result" ? ["free-scan-scored"] : []), ...(scan.marketingOk ? ["sms-offers-ok"] : [])] });
    const { subject, html } = scanNoticeEmail(scan);
    await ghl(`/contacts/${contactId}/notes`, { body: `${subject}\n\n${html.replace(/<br>/g, "\n").replace(/<[^>]+>/g, "")}` });
    await save(id, { crmStatus: "synced", crmContactId: contactId, crmError: null });
  } catch (err) {
    await save(id, { crmStatus: "failed", crmError: (err as Error).message.slice(0, 300) });
    throw err;
  }
}

registerJob("freescan.crm", async (job) => {
  const payload = (job.payload ?? {}) as { id?: unknown; kind?: unknown };
  const kind: CrmKind = payload.kind === "waiting" || payload.kind === "capped" ? payload.kind : "result";
  await syncToCrm(String(payload.id ?? ""), kind);
});
