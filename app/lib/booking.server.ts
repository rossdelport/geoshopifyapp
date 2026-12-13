// The book-a-call page's link to Ross's Google Calendar (rankwithross.com.au/book, Ross 3 Nov 2026).
// Ross connects his calendar once in Admin > System (route dash.admin_.calendar.tsx). After that the page shows his
// free times (Google's free/busy) and a booked call is added to his calendar with a Google Meet link. We email the
// person who booked the time in their own time zone, with the Meet link and a calendar file (Google's own invite gives
// Ross's Perth time, so it only goes out when we can't email). Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (a
// Google Cloud OAuth client).

import { randomUUID } from "node:crypto";
import db from "../db.server";
import { env } from "./env.server";
import { emailConfigured, senderIdentity, sendEmailMessage } from "./email.server";
import { normalizeEmail } from "./check-lead.server";
import { hashIp } from "./public-form.server";
import { EMAIL_LOGO, SITE } from "./tools/site";
import { BOOK_ERRORS, CALL, fitSales, leadTime, openSlots, rossTime, rossTimeShort, theirTime, type Busy } from "./booking";
import { publicCheck, summarise } from "./heatmap";
import { bookingNiche, vslPath } from "./vsl/pages";
import { saveBooking } from "./book-stats.server";
import type { AdTags } from "./book-stats";

const ROW = "booking"; // the one CalendarLink row
export const CALENDAR_REDIRECT = `${SITE}/dash/admin/calendar`;
// Ross (19 Nov 2026): the booking page's emails to him come from his own address, not hello@.
export const BOOKING_FROM = "Rank with Ross <ross@rankwithross.com.au>";
const SCOPES = "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy";
const TIMEOUT = 10_000;

export const googleReady = () => Boolean(env.googleClientId && env.googleClientSecret);

/** Google's sign-in page, asking Ross to let Rank with Ross see his free times and add calls to his calendar. */
export function consentUrl(state: string): string {
  const q = new URLSearchParams({
    client_id: env.googleClientId,
    redirect_uri: CALENDAR_REDIRECT,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline", // a refresh token, so it keeps working
    prompt: "consent", // always hand out a new refresh token
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(body: Record<string, string>) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: env.googleClientId, client_secret: env.googleClientSecret, ...body }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const json = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; error?: string };
  if (!res.ok || !json.access_token) throw new Error(`Google token: ${res.status} ${json.error ?? ""}`.trim());
  return json;
}

/** Ross came back from Google's sign-in: keep the refresh token and the address it belongs to. */
export async function connectCalendar(code: string): Promise<string> {
  const t = await tokenCall({ code, grant_type: "authorization_code", redirect_uri: CALENDAR_REDIRECT });
  if (!t.refresh_token) throw new Error("Google sent no refresh token");
  // The id token came straight from Google over https, so its email can be read without checking the signature.
  let email = "";
  try {
    email = String(JSON.parse(Buffer.from(String(t.id_token).split(".")[1], "base64url").toString()).email ?? "");
  } catch {
    /* no email: still connected */
  }
  await db.calendarLink.upsert({ where: { id: ROW }, update: { email, refreshToken: t.refresh_token }, create: { id: ROW, email, refreshToken: t.refresh_token } });
  cached = null;
  return email;
}

export const calendarStatus = () => db.calendarLink.findUnique({ where: { id: ROW }, select: { email: true, updatedAt: true } });

let cached: { refresh: string; token: string; until: number } | null = null;

/** A fresh access token for Ross's calendar, or null when it isn't connected. */
async function accessToken(): Promise<string | null> {
  if (!googleReady()) return null;
  const link = await db.calendarLink.findUnique({ where: { id: ROW } });
  if (!link) return null;
  if (cached && cached.refresh === link.refreshToken && cached.until > Date.now() + 60_000) return cached.token;
  const t = await tokenCall({ refresh_token: link.refreshToken, grant_type: "refresh_token" });
  cached = { refresh: link.refreshToken, token: t.access_token!, until: Date.now() + (t.expires_in ?? 3600) * 1000 };
  return cached.token;
}

async function google<T>(token: string, path: string, body: unknown): Promise<T> {
  const res = await fetch(`https://www.googleapis.com/calendar/v3/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`Google Calendar ${path.split("?")[0]}: ${res.status} ${(await res.text().catch(() => "")).slice(0, 300)}`);
  return (await res.json()) as T;
}

/** Ross's busy times over the booking window. */
async function busyTimes(token: string, now: Date): Promise<Busy[]> {
  const out = await google<{ calendars?: { primary?: { busy?: { start: string; end: string }[] } } }>(token, "freeBusy", {
    timeMin: now.toISOString(),
    timeMax: new Date(now.getTime() + (CALL.daysAhead + 1) * 86_400_000).toISOString(),
    items: [{ id: "primary" }],
  });
  return (out.calendars?.primary?.busy ?? []).map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
}

/** The free times to show on the page, or null when booking online isn't set up (the page then says text Ross). */
export async function freeSlots(now = new Date()): Promise<string[] | null> {
  try {
    const token = await accessToken();
    return token ? openSlots(now, await busyTimes(token, now)) : null;
  } catch (err) {
    console.error("[book] could not read Ross's calendar", err);
    await calendarDown(err, now);
    return null;
  }
}

// Ross (19 Nov 2026, A$100 a day of ads going to the calendar): when the page can't read his calendar it quietly says
// "Text Ross" instead of showing times, so he gets an email, at most once every 6 hours. The usual cause is Google
// ending the link (a consent screen left in "Testing" ends it 7 days after connecting). First written in PR #50.
let lastAlert = 0;
async function calendarDown(err: unknown, now: Date) {
  if (!env.alertEmail || !emailConfigured() || now.getTime() - lastAlert < 6 * 3_600_000) return;
  lastAlert = now.getTime();
  const why = clean(err instanceof Error ? err.message : err, 300).replace(/&/g, "&amp;");
  const html =
    `<p>Your booking calendar (${SITE}/book and the calendar on your /for pages) can't read your Google Calendar right now, so it says "Text Ross to pick a time" instead of showing your free times. Nobody can book online until it's fixed.</p>` +
    `<p>To fix it, open <a href="${SITE}/dash/admin/system">Admin, System</a> and press Connect again.</p>` +
    `<p>What Google said: ${why}</p>`;
  await sendEmailMessage({ to: [env.alertEmail], from: BOOKING_FROM, subject: "Your booking page can't see your calendar", html }).catch((e) => console.error("[book] could not email Ross about his calendar", e));
}

/** Trimmed, spaces squeezed, no control characters or angle brackets. */
const clean = (raw: unknown, max: number) =>
  String(raw ?? "")
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

// Bookings per scrambled IP in the last day, kept in memory (a deploy starts again; Google's free/busy stops two
// people taking the same time).
const recent = new Map<string, number[]>();
const MAX_PER_IP = 3;

export type BookResult = { ok: true; start: string; email: string } | { ok: false; error: string; slots?: string[] };

export interface BookInput {
  start: unknown;
  name: unknown;
  email: unknown;
  store: unknown;
  shopify?: unknown; // "yes" or "no": do they have a Shopify brand?
  sales?: unknown; // how much the store sells a month, a value from SALES
  niche?: unknown; // a niche page's slug (/book?for=<slug>, app/lib/vsl/pages.ts): books without the store questions
  map?: unknown; // the free map check they booked from (/visibility's "Book a call" button, /book?map=<id>)
  tz?: unknown; // the person's time zone from their browser ("Australia/Sydney"), to tell Ross the time where they are
  honeypot?: unknown;
  from?: Record<string, unknown>; // the ad's utm_* tags, for Ross's email
  ad?: AdTags; // the same tags, for the ad chart on the admin Overview
  ip: string | null;
}

/**
 * The free map check a booking came from, if the id is one of ours: their phone and a one-line result for Ross. A map
 * from the free scan (/free-scan) says so, with the scan's score.
 */
async function mapCheck(id: unknown): Promise<{ id: string; phone: string; result: string; business: string; scan: boolean } | null> {
  const s = String(id ?? "");
  if (!/^[a-z0-9]{20,40}$/i.test(s)) return null;
  const row = await db.heatmapCheck.findUnique({ where: { id: s }, include: { freeScan: { select: { score: true } } } }).catch(() => null);
  if (!row) return null;
  const who = row.business ?? `“${row.query}”`;
  const sum = summarise(publicCheck(row).ranks);
  const map = row.status === "done" ? `top 3 in ${sum.top3} of ${sum.checked} spots` : "no finished map";
  const result = row.freeScan ? `${who}, free scan ${row.freeScan.score !== null ? `${row.freeScan.score}/100` : "not complete"}, ${map}` : `${who}${row.status === "done" ? ", " : " ("}${map}${row.status === "done" ? "" : ")"}`;
  return { id: row.id, phone: row.phone, result, business: row.business ?? row.query, scan: Boolean(row.freeScan) };
}

export async function bookCall(input: BookInput, now = new Date()): Promise<{ status: number; result: BookResult }> {
  const fail = (status: number, error: string, slots?: string[]) => ({ status, result: { ok: false as const, error, ...(slots ? { slots } : {}) } });
  const name = clean(input.name, 80);
  const email = normalizeEmail(input.email);
  const store = clean(input.store, 200);
  const start = String(input.start ?? "");
  if (!name) return fail(400, BOOK_ERRORS.name);
  if (!email) return fail(400, BOOK_ERRORS.email);
  // A niche page's visitors (brokers, installers, agents, tradies: Ross, 17 Nov 2026) aren't online stores, so /book
  // skips the store questions for them and the booking says which page they came from.
  const niche = bookingNiche(input.niche);
  // Booked from the free map check (Ross, 6 Dec 2026): his map email went out before they picked a time, so the
  // booking carries their phone and map result, and Ross has it all in one email. We already know their business, so
  // a website is only asked for, not needed (many tradies have none).
  const map = await mapCheck(input.map);
  if (!/\w\.\w/.test(store) && !(niche && map)) return fail(400, niche ? BOOK_ERRORS.site : BOOK_ERRORS.store);
  // Everyone else only sees the times as a Shopify brand selling A$5,000 or more a month, so anything else is refused.
  const sales = niche ? null : fitSales(input.shopify, input.sales);
  if (!niche && !sales) return fail(400, BOOK_ERRORS.questions);
  // A bot filled the hidden field: say yes and book nothing.
  if (String(input.honeypot ?? "").trim()) return { status: 200, result: { ok: true, start, email } };
  const about = niche
    ? [`Website: ${store || "none given"}`, ...(map ? [] : [`Business: ${niche.label}`, `From the page: ${SITE}${vslPath(niche.slug)}`])]
    : [`Store: ${store}`, "Shopify brand: Yes", `Sells a month: ${sales}`];
  if (map) about.push(`Phone: ${map.phone}`, `${map.scan ? "Free scan" : "Free map check"}: ${map.result}`, `Their map: ${SITE}/visibility?r=${map.id}`);

  const ip = hashIp(input.ip);
  const dayAgo = now.getTime() - 86_400_000;
  const mine = (recent.get(ip) ?? []).filter((t) => t > dayAgo);
  if (mine.length >= MAX_PER_IP) return fail(429, BOOK_ERRORS.tooMany);

  const token = await accessToken();
  if (!token) return fail(503, BOOK_ERRORS.closed);
  const slots = openSlots(now, await busyTimes(token, now));
  if (!slots.includes(start)) return fail(409, BOOK_ERRORS.taken, slots);

  const end = new Date(Date.parse(start) + CALL.minutes * 60_000).toISOString();
  // Google's invite gives the time in Ross's Perth time whatever the event says, and Outlook shows the same invite in
  // the person's own time, so a Sydney lead saw both 10 am and 1 pm and joined 3 hours early (Ross, 7 Dec 2026). So
  // Google sends nothing and we email them one time, in their own time zone. Only without email does Google's go out.
  const ours = emailConfigured();
  const event = await google<GoogleEvent>(token, `calendars/primary/events?conferenceDataVersion=1&sendUpdates=${ours ? "none" : "all"}`, {
    summary: `Rank with Ross call: Ross and ${name}`,
    description: `Booked at ${SITE}/book\n\nName: ${name}\nEmail: ${email}\n${about.join("\n")}`,
    start: { dateTime: start },
    end: { dateTime: end },
    attendees: [{ email, displayName: name }],
    conferenceData: { createRequest: { requestId: randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
  });
  recent.set(ip, [...mine, now.getTime()]);
  const meet = meetLink(event);
  let told = false;
  if (ours) {
    const msg = callEmail({ name, start, end, tz: input.tz, meet, uid: event.iCalUID, now });
    told = await sendEmailMessage({ to: [email], from: BOOKING_FROM, ...msg })
      .then(() => true)
      .catch((err) => {
        console.error("[book] booked, but the email to the person failed", err);
        return false;
      });
  }
  // Keep the call and the answers for Admin > Calls (Ross, 6 Nov 2026: "please store that information too").
  const ad = input.ad;
  // A niche page's booking keeps the page in place of a sales answer, which Admin > Calls shows as it is.
  const call = { startsAt: new Date(start), name, email, store: store || map?.business || "", sales: map ? (map.scan ? "Free scan" : "Map check") : niche ? `${niche.label} page` : String(input.sales) };
  const from = { utmSource: ad?.utmSource ?? null, utmCampaign: ad?.utmCampaign ?? null, utmContent: ad?.utmContent ?? null, referrer: ad?.referrer ?? null };
  await db.callBooking.create({ data: { ...call, ...from } }).catch((err) => console.error("[book] booked, but could not save it for Admin > Calls", err));
  // A free scan's booking: the scan records that they booked (lib/free-scan.server.ts).
  if (map?.scan) await db.freeScan.updateMany({ where: { heatmapId: map.id, bookedAt: null }, data: { bookedAt: now } }).catch((err) => console.error("[book] booked, but could not mark the free scan", err));
  if (ad) await saveBooking(ad, niche ? null : String(input.sales), now).catch((err) => console.error("[book] booked, but could not count it for the ad chart", err));

  // Tell Ross (Google doesn't email you about events added to your own calendar).
  if (env.alertEmail && emailConfigured()) {
    const ad = Object.entries(input.from ?? {})
      .map(([k, v]) => [k, clean(v, 200)])
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const lines = [`<b>Name:</b> ${esc(name)}`, `<b>Email:</b> ${esc(email)}`, ...about.map((l) => {
      const [key, ...rest] = l.split(": ");
      return `<b>${key}:</b> ${esc(rest.join(": "))}`;
    })];
    if (ad) lines.push(`<b>Came from:</b> ${esc(ad)}`);
    // The day and time first, big, and at the start of the subject, so Ross sees it at a glance (Ross, 6 Dec 2026:
    // "include ... what time and date in the email so i can see it at a glance").
    const theirs = theirTime(start, input.tz);
    const when = [
      `<p style="margin:0;font-size:24px;font-weight:700">${rossTime(start)}</p>`,
      `<p style="margin:4px 0 16px;color:#555">Your time (Perth).${theirs ? ` For them it's ${esc(theirs)}.` : ""} It's in your Google Calendar with a Meet link.</p>`,
      told
        ? `<p style="margin:0 0 16px;color:#555">We emailed them the time as ${esc(leadTime(start, input.tz))}${meet ? ", with the Meet link" : ""}.</p>`
        : `<p style="margin:0 0 16px;color:#b42318"><b>${ours ? "Our email to them failed" : "Email isn't set up, so Google sent them its invite in Perth time"}. Please send them the time (${esc(leadTime(start, input.tz))}) and the Meet link.</b></p>`,
      meet ? "" : `<p style="margin:0 0 16px;color:#b42318"><b>Google made no Meet link. Please send them one.</b></p>`,
    ].join("");
    await sendEmailMessage({
      to: [env.alertEmail],
      from: BOOKING_FROM,
      subject: `${rossTimeShort(start)}: call booked with ${name}`,
      html: `${when}<p>${lines.join("<br>")}</p>`,
    }).catch((err) =>
      console.error("[book] booked, but the email to Ross failed", err),
    );
  }
  return { status: 200, result: { ok: true, start, email } };
}

type GoogleEvent = { iCalUID?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };

/** The event's Google Meet link, if Google made one. */
function meetLink(event: GoogleEvent | null | undefined): string | null {
  const link = event?.hangoutLink ?? event?.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri;
  return link && /^https:\/\/meet\.google\.com\//.test(link) ? link : null;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A calendar file for the call (times in UTC, so every calendar app shows it in the person's own time). */
export function callIcs(o: { start: string; end: string; meet: string | null; uid?: string; now: Date }): string {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Rank with Ross//Book a call//EN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${o.uid && /^[\w.@-]{1,200}$/.test(o.uid) ? o.uid : `${randomUUID()}@rankwithross.com.au`}`,
    `DTSTAMP:${stamp(o.now.toISOString())}`,
    `DTSTART:${stamp(o.start)}`,
    `DTEND:${stamp(o.end)}`,
    "SUMMARY:Call with Ross (Rank with Ross)",
    ...(o.meet ? [`DESCRIPTION:Join on Google Meet: ${o.meet}`, `LOCATION:${o.meet}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}

/**
 * The email to the person who booked: the call's day and time once, in their own time zone ("Monday 7 December,
 * 1:00 pm Sydney time"), the Google Meet link and a calendar file. It never shows Ross's Perth time to someone
 * elsewhere. From Ross's own address, so a reply reaches him.
 */
export function callEmail(o: { name: string; start: string; end: string; tz: unknown; meet: string | null; uid?: string; now: Date }) {
  const first = o.name.split(/\s+/)[0] || o.name;
  const [day, time] = leadTime(o.start, o.tz).split(", ");
  const purple = "#6c5cf2";
  const font = "font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif;";
  const join = o.meet
    ? `<table role="presentation" cellpadding="0" cellspacing="0" align="center" style="margin:0 auto 12px;"><tr>
<td bgcolor="${purple}" style="background:${purple};border-radius:12px;">
<a href="${esc(o.meet)}" style="display:inline-block;padding:14px 30px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:12px;">Join the call on Google Meet</a>
</td></tr></table>
<p style="margin:0 0 22px;font-size:13px;line-height:1.5;color:#6e717a;word-break:break-all;">Or use this link: <a href="${esc(o.meet)}" style="color:${purple};text-decoration:none;">${esc(o.meet)}</a></p>`
    : `<p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#53565f;">Ross will email you the Google Meet link before the call.</p>`;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f3f9;">
<div style="display:none;max-height:0;overflow:hidden;">${esc(day)}, ${esc(time)}. Your free 15 minute call with Ross.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3f9;padding:36px 14px;${font}">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;">
<tr><td align="center" style="padding:0 0 20px;font-size:21px;font-weight:700;letter-spacing:-0.02em;color:#0e0e13;">
${EMAIL_LOGO}Rank with Ross
</td></tr>
<tr><td style="background:#ffffff;border:1px solid #e9e7f3;border-radius:20px;padding:36px 32px;text-align:center;">
<h1 style="margin:0 0 10px;font-size:23px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:#0e0e13;">You’re booked, ${esc(first)}!</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#53565f;">Your free 15 minute call with Ross is on:</p>
<p style="margin:0;font-size:22px;line-height:1.3;font-weight:700;color:#0e0e13;">${esc(day)}</p>
<p style="margin:2px 0 24px;font-size:22px;line-height:1.3;font-weight:700;color:${purple};">${esc(time)}</p>
${join}
<p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#53565f;">To add it to your calendar, open the file at the bottom of this email.</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#53565f;">Need another time? Reply to this email, or text Ross on 0400 369 865.</p>
</td></tr>
<tr><td align="center" style="padding:20px 12px 0;font-size:12px;line-height:1.6;color:#6e717a;">
You booked this call at <a href="${SITE}" style="color:#6e717a;text-decoration:underline;">rankwithross.com.au</a>.<br>${esc(senderIdentity().line)}
</td></tr>
</table>
</td></tr></table>
</body></html>`;
  const text = [
    `You’re booked, ${first}!`,
    "",
    `Your free 15 minute call with Ross is on ${day}, ${time}.`,
    "",
    o.meet ? `Join the call on Google Meet: ${o.meet}` : "Ross will email you the Google Meet link before the call.",
    "",
    "To add it to your calendar, open the file at the bottom of this email.",
    "Need another time? Reply to this email, or text Ross on 0400 369 865.",
    "",
    senderIdentity().line,
  ].join("\n");
  return {
    subject: `Your call with Ross: ${leadTime(o.start, o.tz, true)}`,
    html,
    text,
    attachments: [{ filename: "call-with-ross.ics", content: Buffer.from(callIcs(o)) }],
  };
}
