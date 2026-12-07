// Version 2 of Ross's Chrome extension (Ross, 7 Dec 2026: "can you now please build the other things we spoke about that
// would make this the ultimate tool please"). The rules with no network in them, for: recent reviews, replies and Google
// posts; how far each business is from the search; why the top 3 are there; weak profiles in an area (people to call);
// the website check; the AI check; and finding the business on listing sites. The work that calls Google, the website
// and the AI tools is in lib/extension-tools.server.ts; version 1's rules (the score, the top 3) are in lib/extension.ts.
//
// Every line here says only what the data says. Nothing promises a place on Google.

import { outreachKind } from "./sources";
import type { Check, Profile } from "./extension";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;
const DAY = 86_400_000;

// ---------- Map pictures ----------

/** A real OpenStreetMap tile address, or null. Zoom 3 to 18 covers anything a map check shows. */
export function cleanTile(z: unknown, x: unknown, y: unknown): { z: number; x: number; y: number } | null {
  const n = (v: unknown) => (typeof v === "string" && /^\d{1,6}$/.test(v) ? Number(v) : NaN);
  const zz = n(z);
  const xx = n(x);
  const yy = n(String(y ?? "").replace(/\.png$/, ""));
  if (!Number.isInteger(zz) || zz < 3 || zz > 18) return null;
  const max = 2 ** zz;
  if (!Number.isInteger(xx) || !Number.isInteger(yy) || xx >= max || yy >= max) return null;
  return { z: zz, x: xx, y: yy };
}

// ---------- Reviews and posts ----------

/** How busy a Google profile is. Null parts: Google didn't answer, shown as "?". */
export interface Activity {
  /** Reviews written (or changed) in the last 30 days, from the newest 100 Google gives. */
  reviews30: number | null;
  /** True when all 100 read were from the last 30 days, so there may be more. */
  more: boolean;
  /** Of the newest reviews read (up to 20), how many have a reply from the owner. */
  replied: number | null;
  sampled: number;
  lastReviewAt: string | null;
  lastPostAt: string | null;
  /** Google posts in the last 90 days (of the newest 10 Google gives). */
  posts90: number | null;
}

export const REVIEWS_READ = 100;
const REPLY_SAMPLE = 20;

type ReviewsAnswer = { search_metadata?: { status?: string }; reviews?: { iso_date?: unknown; response?: unknown }[] | null };

/** The newest reviews (litescrape Google Maps reviews, newest first). Null when Google didn't answer. */
export function reviewActivity(raw: unknown, now: Date): Pick<Activity, "reviews30" | "more" | "replied" | "sampled" | "lastReviewAt"> | null {
  const r = raw as ReviewsAnswer | null;
  if (!r || (!Array.isArray(r.reviews) && r.search_metadata?.status !== "Success")) return null;
  const list = (r.reviews ?? []).filter((x) => x && typeof x === "object");
  const dates = list.map((x) => Date.parse(String(x.iso_date ?? ""))).filter((t) => Number.isFinite(t));
  const recent = dates.filter((t) => now.getTime() - t <= 30 * DAY).length;
  const sample = list.slice(0, REPLY_SAMPLE);
  return {
    reviews30: recent,
    more: list.length >= REVIEWS_READ && recent === list.length,
    replied: sample.filter((x) => Boolean(x.response && typeof x.response === "object")).length,
    sampled: sample.length,
    lastReviewAt: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
  };
}

/** The business's Google posts (litescrape Google Maps posts, newest first). Null when Google didn't answer. */
export function postActivity(raw: unknown, now: Date): Pick<Activity, "lastPostAt" | "posts90"> | null {
  const r = raw as { search_metadata?: { status?: string }; posts?: { posted_at?: unknown }[] | null } | null;
  if (!r || (!Array.isArray(r.posts) && r.search_metadata?.status !== "Success")) return null;
  const dates = (r.posts ?? []).map((p) => Date.parse(String(p?.posted_at ?? ""))).filter((t) => Number.isFinite(t));
  return {
    lastPostAt: dates.length ? new Date(Math.max(...dates)).toISOString() : null,
    posts90: dates.filter((t) => now.getTime() - t <= 90 * DAY).length,
  };
}

export const emptyActivity = (): Activity => ({ reviews30: null, more: false, replied: null, sampled: 0, lastReviewAt: null, lastPostAt: null, posts90: null });

const daysAgo = (iso: string | null, now: Date) => (iso ? Math.floor((now.getTime() - Date.parse(iso)) / DAY) : null);

/**
 * Tips about how busy the profile is. They are lines of "What's missing" worth no points, so the score (and its
 * weights in the extension's README) stays the same.
 */
export function activityChecks(a: Activity, now: Date): Check[] {
  const out: Check[] = [];
  if (a.reviews30 !== null) {
    out.push({
      key: "fresh-reviews",
      label: "New reviews",
      max: 0,
      points: 0,
      have: a.more ? `${REVIEWS_READ}+ in 30 days` : `${a.reviews30} in 30 days`,
      tip: a.reviews30 >= 4 ? null : "Ask every happy customer for a review after each job. A steady trickle looks better than a burst.",
    });
  }
  if (a.replied !== null && a.sampled > 0) {
    out.push({
      key: "replies",
      label: "Replies to reviews",
      max: 0,
      points: 0,
      have: `${a.replied} of the last ${a.sampled}`,
      tip: a.replied >= Math.ceil(a.sampled * 0.8) ? null : "Reply to every review. Say thanks, and name the job and the suburb in your own words.",
    });
  }
  if (a.posts90 !== null) {
    const ago = daysAgo(a.lastPostAt, now);
    out.push({
      key: "posts",
      label: "Google posts",
      max: 0,
      points: 0,
      have: a.lastPostAt === null ? "None" : ago !== null && ago <= 1 ? "Last one today" : `Last one ${plural(ago ?? 0, "day")} ago`,
      tip: ago !== null && ago <= 14 ? null : "Post on the Google profile each week: a photo of a real job and a line about it.",
    });
  }
  return out;
}

// ---------- Distance and why the top 3 are there ----------

/** Kilometres between two spots (the haversine formula), to one decimal place. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(12_742 * Math.asin(Math.sqrt(h)) * 10) / 10;
}

/**
 * How far a business is from where the search was made. Null when Google has no spot for it, or only a rough one: a
 * business that hides its address gets a point near the middle of the area it serves, so a distance would mislead.
 */
export function kmFrom(p: Pick<Profile, "lat" | "lng" | "address">, from: { lat: number; lng: number } | null): number | null {
  return from && p.address && p.lat !== null && p.lng !== null ? distanceKm(from, { lat: p.lat, lng: p.lng }) : null;
}

// Words that say what a business does, not who it is; they don't make a name stand out.
const GENERIC = new Set(
  "the and of a an in at for to & + pty ltd limited co company group services service solutions sydney melbourne brisbane perth adelaide hobart darwin canberra gold coast australia australian nsw vic qld wa sa tas nt act".split(
    " ",
  ),
);
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Does the business name have the search's own words in it (like "plumbing" for "plumber")? */
export function nameHasSearch(name: string, keyword: string): boolean {
  const stem = (w: string) => w.replace(/(ing|ers|er|s)$/, "");
  const inName = new Set(words(name).map(stem));
  const asked = words(keyword).filter((w) => w.length > 2 && !GENERIC.has(w)).map(stem);
  return asked.length > 0 && asked.some((w) => inName.has(w));
}

/** Plain reasons a business shows where it does: facts only, each a few words. */
export function whyChips(p: Profile & { km?: number | null }, keyword: string): string[] {
  const out: string[] = [];
  if (!p.address) out.push("Address hidden");
  else if (typeof p.km === "number") out.push(p.km < 1 ? "Under 1 km away" : `${p.km} km away`);
  out.push(plural(p.reviews, "review"));
  if (p.rating !== null && p.reviews) out.push(`${p.rating.toFixed(1)} stars`);
  if (nameHasSearch(p.name, keyword)) out.push(`“${keyword}” in the name`);
  if (p.category) out.push(p.category);
  return out;
}

/** What makes a profile weak: the reasons to call them. Empty: nothing stands out. */
export function weakFlags(p: Profile): string[] {
  const out: string[] = [];
  if (p.reviews < 10) out.push(p.reviews ? `Only ${plural(p.reviews, "review")}` : "No reviews");
  if (p.rating !== null && p.reviews && p.rating < 4.2) out.push(`${p.rating.toFixed(1)} stars`);
  if (!p.website) out.push("No website");
  if (p.photos !== null && p.photos < 10) out.push(p.photos ? `Only ${plural(p.photos, "photo")}` : "No photos");
  if (p.claimed === false) out.push("Not claimed");
  if (!p.hours) out.push("No hours");
  return out;
}

// ---------- The website check ----------

/** An Australian phone number as digits only, starting with 0 (or 13/1300/1800), so two ways of writing it match. */
export function phoneDigits(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("+61")) d = `0${d.slice(3)}`;
  else if (d.startsWith("61") && d.length === 11) d = `0${d.slice(2)}`;
  d = d.replace(/\D/g, "");
  return d.length >= 6 ? d : null;
}

export const samePhone = (a: string | null | undefined, b: string | null | undefined) => {
  const x = phoneDigits(a);
  const y = phoneDigits(b);
  return Boolean(x && y && x === y);
};

/**
 * Does one business name mean the other? "Dial Up Plumbing" and "Dial Up Plumbing Sydney" do; "Sydney Plumbing" and
 * "Dial Up Plumbing" don't. The shorter name's own words must all be in the longer one and make up most of it.
 */
export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const x = [...new Set(words(a).filter((w) => !GENERIC.has(w)))];
  const y = [...new Set(words(b).filter((w) => !GENERIC.has(w)))];
  if (!x.length || !y.length) return words(a).join(" ") === words(b).join(" ");
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.every((w) => long.includes(w)) && short.length / long.length >= 0.6;
}

/** The business details in a page's code (schema.org JSON-LD): the first business found, or null. */
export interface PageSchema {
  type: string;
  name: string | null;
  phone: string | null;
  suburb: string | null;
}

const BUSINESS_TYPE = /business|service|plumber|electrician|contractor|roofing|locksmith|hvac|painter|moving|dentist|store|agent|attorney|legal|accounting|automotive|repair|clinic|physician|cleaning|restaurant|organization/i;

export function readSchema(html: string): PageSchema | null {
  const blocks = [...html.slice(0, 800_000).matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  const found: PageSchema[] = [];
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== "object" || depth > 6) return;
    if (Array.isArray(node)) return node.forEach((n) => visit(n, depth + 1));
    const o = node as Record<string, unknown>;
    if (Array.isArray(o["@graph"])) visit(o["@graph"], depth + 1);
    const types = (Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]]).filter((t): t is string => typeof t === "string");
    const type = types.find((t) => BUSINESS_TYPE.test(t) && !/^(WebSite|WebPage|Person|Product|Offer|Review|Service)$/.test(t));
    if (type) {
      const address = (Array.isArray(o.address) ? o.address[0] : o.address) as Record<string, unknown> | undefined;
      found.push({ type, name: text(o.name, 160), phone: text(o.telephone, 40), suburb: text(address?.addressLocality, 80) });
    }
  };
  for (const b of blocks) {
    try {
      visit(JSON.parse(b[1].trim()), 0);
    } catch {
      /* a broken block: Google can't read it either */
    }
  }
  return found.find((f) => f.name || f.phone) ?? found[0] ?? null;
}

/** Is the phone number near the top of the page (in the header, or in the first part of what people read)? */
export function phoneAtTop(html: string, phone: string | null): boolean {
  const body = /<body\b[^>]*>([\s\S]*)/i.exec(html)?.[1] ?? html;
  const header = /<header\b[\s\S]*?<\/header>/i.exec(body)?.[0] ?? "";
  const start = body.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, " ").slice(0, 12_000);
  const top = `${header} ${start}`;
  if (/href=["']tel:/i.test(top)) return true;
  const want = phoneDigits(phone);
  if (!want) return false;
  const digits = top.replace(/<[^>]*>/g, " ").replace(/[^\d+]/g, (c) => (c === "+" ? c : ""));
  return digits.includes(want.slice(1)) || digits.includes(`61${want.slice(1)}`);
}

export const hasViewport = (html: string) => /<meta\b[^>]*name=["']viewport["'][^>]*>/i.test(html.slice(0, 200_000));
export const hasTelLink = (html: string) => /href=["']tel:/i.test(html);

/** The page addresses in a sitemap (or the child sitemaps of a sitemap index). */
export function sitemapUrls(xml: string): { pages: string[]; sitemaps: string[] } {
  const locs = [...xml.slice(0, 3_000_000).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  const isIndex = /<sitemapindex\b/i.test(xml);
  return isIndex ? { pages: [], sitemaps: locs.slice(0, 20) } : { pages: locs.slice(0, 2000), sitemaps: [] };
}

/** Google's Lighthouse answer for a phone (DataForSEO): the speed score out of 100 and when the main part showed. */
export function parseLighthouse(raw: unknown): { score: number; lcpSeconds: number | null } | null {
  const result = (raw as { tasks?: { result?: unknown[] | null }[] })?.tasks?.[0]?.result?.[0] as Record<string, unknown> | undefined;
  const lh = (result?.lighthouseResult ?? result) as { categories?: { performance?: { score?: unknown } }; audits?: Record<string, { numericValue?: unknown }> } | undefined;
  const score = num(lh?.categories?.performance?.score);
  if (score === null) return null;
  const lcp = num(lh?.audits?.["largest-contentful-paint"]?.numericValue);
  return { score: Math.round(score * 100), lcpSeconds: lcp === null ? null : Math.round(lcp / 100) / 10 };
}

/** One line of the website check: pass, fail, or unknown (null), with what we saw and what to do. */
export interface SiteItem {
  key: string;
  label: string;
  ok: boolean | null;
  have: string;
  tip: string | null;
}

export interface SiteFacts {
  url: string;
  title: string | null;
  description: string | null;
  h1s: string[];
  viewport: boolean;
  telLink: boolean;
  phoneTop: boolean;
  pagePhone: string | null;
  schema: PageSchema | null;
  speed: { score: number; lcpSeconds: number | null } | null;
  /** AI crawlers: "ok", "blocked" (with who), or null when robots.txt couldn't be read. */
  aiBlocked: string[] | null;
  servicePages: string[] | null;
  suburbPages: string[] | null;
}

export interface SiteProfile {
  name: string;
  phone: string | null;
  services: number;
}

export function siteItems(f: SiteFacts, p: SiteProfile): SiteItem[] {
  const items: SiteItem[] = [];
  const add = (i: SiteItem) => items.push(i);
  const t = f.title?.length ?? 0;
  add({
    key: "title",
    label: "Page title",
    ok: t >= 20 && t <= 65,
    have: f.title ? `“${f.title}” (${t} letters)` : "None",
    tip: !f.title ? "Add a page title that says what you do and where." : t > 65 ? "Make the title shorter, about 50 to 60 letters, so Google doesn’t cut it off." : t < 20 ? "Make the title say what you do and where, like “Plumber in Earlwood | Name”." : null,
  });
  const d = f.description?.length ?? 0;
  add({
    key: "description",
    label: "Page description",
    ok: d >= 70 && d <= 165,
    have: f.description ? `${d} letters` : "None",
    tip: !f.description ? "Add a description: one or two lines on what you do, where, and why pick you." : d > 165 ? "Make the description shorter, about 140 to 155 letters." : d < 70 ? "Make the description longer: what you do, where, and why pick you." : null,
  });
  add({
    key: "h1",
    label: "Main heading",
    ok: f.h1s.length === 1,
    have: f.h1s.length ? (f.h1s.length === 1 ? `“${f.h1s[0].slice(0, 80)}”` : `${f.h1s.length} main headings`) : "None",
    tip: !f.h1s.length ? "Add one big heading at the top that says what you do and where." : f.h1s.length > 1 ? "Use one main heading per page, so it’s clear what the page is about." : null,
  });
  add({
    key: "phone-top",
    label: "Phone number at the top",
    ok: f.phoneTop,
    have: f.phoneTop ? "Yes" : "No",
    tip: f.phoneTop ? null : "Put the phone number at the top of every page, where people see it straight away.",
  });
  add({
    key: "tap-call",
    label: "Tap to call on phones",
    ok: f.telLink,
    have: f.telLink ? "Yes" : "No",
    tip: f.telLink ? null : "Make the phone number a link, so people on a phone can tap it to call.",
  });
  add({
    key: "mobile",
    label: "Fits a phone screen",
    ok: f.viewport,
    have: f.viewport ? "Yes" : "No",
    tip: f.viewport ? null : "The page isn’t set up for phones. Most people searching for a local business are on a phone.",
  });
  add({
    key: "speed",
    label: "Speed on a phone",
    ok: f.speed ? f.speed.score >= 50 : null,
    have: f.speed ? `${f.speed.score} out of 100${f.speed.lcpSeconds !== null ? `, main part shows in ${f.speed.lcpSeconds} s` : ""}` : "?",
    tip: !f.speed || f.speed.score >= 50 ? null : "The page is slow on a phone. Smaller pictures and fewer add-ons usually help most.",
  });
  add({
    key: "schema",
    label: "Business details code",
    ok: Boolean(f.schema),
    have: f.schema ? f.schema.type : "None",
    tip: f.schema ? null : "Add the business details code (name, phone, area, hours) that Google and AI read behind the page.",
  });
  // Does what the website says match the Google profile? The code first, then the number people see.
  const nameOk = f.schema?.name ? sameName(f.schema.name, p.name) : null;
  const sitePhone = f.schema?.phone ?? f.pagePhone;
  const phoneOk = sitePhone && p.phone ? samePhone(sitePhone, p.phone) : null;
  const match = nameOk === false || phoneOk === false ? false : nameOk || phoneOk ? true : null;
  add({
    key: "match",
    label: "Matches the Google profile",
    ok: match,
    have:
      match === null
        ? "?"
        : [nameOk === false ? `Name on site: ${f.schema?.name}` : null, phoneOk === false ? `Phone on site: ${sitePhone}` : null].filter(Boolean).join(". ") || "Name and phone match",
    tip: match === false ? `Use the same name and phone as the Google profile everywhere (${p.name}${p.phone ? `, ${p.phone}` : ""}).` : null,
  });
  add({
    key: "ai",
    label: "AI tools can read it",
    ok: f.aiBlocked === null ? null : f.aiBlocked.length === 0,
    have: f.aiBlocked === null ? "?" : f.aiBlocked.length ? `Blocks ${f.aiBlocked.join(", ")}` : "Yes",
    tip: f.aiBlocked?.length ? "The site’s robots.txt file turns away some AI tools, so they can’t read it or suggest the business." : null,
  });
  if (f.servicePages !== null) {
    const n = f.servicePages.length;
    add({
      key: "service-pages",
      label: "A page for each service",
      ok: n >= 3,
      have: n ? plural(n, "service page") : "None found",
      tip: n >= 3 ? null : `Give each main job its own page${p.services ? ` (the Google profile lists ${plural(p.services, "service")})` : ""}.`,
    });
  }
  if (f.suburbPages !== null) {
    const n = f.suburbPages.length;
    add({
      key: "suburb-pages",
      label: "A page for each suburb",
      ok: n >= 3,
      have: n ? plural(n, "suburb page") : "None found",
      tip: n >= 3 ? null : "Add a real page for each main suburb you work in, with jobs you’ve done there.",
    });
  }
  return items;
}

/** Without AI: page addresses that look like a service or a suburb page, from the address alone. */
export function guessPageKinds(urls: string[]): { services: string[]; suburbs: string[] } {
  const services: string[] = [];
  const suburbs: string[] = [];
  for (const u of urls) {
    let path = "";
    try {
      path = new URL(u).pathname.toLowerCase();
    } catch {
      continue;
    }
    if (/\/(areas?|suburbs?|locations?|service-areas?|areas-we-service|we-service)\/[^/]+/.test(path) || /-(in|near)-[a-z-]+\/?$/.test(path)) suburbs.push(u);
    else if (/\/services?\/[^/]+/.test(path)) services.push(u);
  }
  return { services: services.slice(0, 100), suburbs: suburbs.slice(0, 100) };
}

// ---------- The AI check ----------

export const AI_ENGINES = ["chatgpt", "gemini", "aio"] as const;
export type AiEngine = (typeof AI_ENGINES)[number];
export const AI_ENGINE_LABELS: Record<AiEngine, string> = { chatgpt: "ChatGPT", gemini: "Gemini", aio: "Google’s AI answer" };

/** What a customer would type: "best plumber in Earlwood". */
export const aiQuestion = (trade: string, place: string) => `best ${trade.trim()} in ${place.trim()}`;

/** Is this business one of the names an AI gave? */
export function isNamed(names: string[], business: string): number | null {
  const i = names.findIndex((n) => sameName(n, business));
  return i >= 0 ? i + 1 : null;
}

/** Without AI to read the answer: is the business named anywhere in it? */
export function namedInText(answer: string, business: string): boolean {
  const want = words(business).filter((w) => !GENERIC.has(w));
  if (!want.length) return false;
  const have = new Set(words(answer));
  return want.every((w) => have.has(w));
}

export interface AiSite {
  domain: string;
  url: string;
  /** How many of the AI tools used it. */
  engines: number;
  kind: "listing" | "forum" | "video" | "article" | "other";
}

const host = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

/** The websites the AI tools used, most used first. The business's own website is left out. */
export function aiSites(lists: { url: string }[][], ownSite: string | null): AiSite[] {
  const own = ownSite ? host(ownSite.startsWith("http") ? ownSite : `https://${ownSite}`) : null;
  const seen = new Map<string, AiSite>();
  for (const list of lists) {
    const inThis = new Set<string>();
    for (const s of list) {
      const d = host(s.url);
      if (!d || d === own || /(^|\.)google\.|(^|\.)bing\.com$|(^|\.)openai\.com$/.test(d) || inThis.has(d)) continue;
      inThis.add(d);
      const k = outreachKind(s.url, d);
      const kind: AiSite["kind"] = k === "directory" ? "listing" : k === "forum" || k === "qa" ? "forum" : k === "video" ? "video" : k === "article" ? "article" : "other";
      const have = seen.get(d);
      if (have) have.engines += 1;
      else seen.set(d, { domain: d, url: s.url, engines: 1, kind });
    }
  }
  return [...seen.values()].sort((a, b) => b.engines - a.engines || (a.kind === "listing" ? -1 : 0) - (b.kind === "listing" ? -1 : 0)).slice(0, 20);
}

// ---------- Listing sites ----------

/** Listing sites to look for a business on (checked 7 Dec 2026). Some charge for leads: ask the client before paying for anything. */
export const LISTING_SITES: { domain: string; name: string; join: string }[] = [
  { domain: "facebook.com", name: "Facebook", join: "https://www.facebook.com/pages/create" },
  { domain: "instagram.com", name: "Instagram", join: "https://www.instagram.com/" },
  { domain: "yelp.com.au", name: "Yelp", join: "https://biz.yelp.com.au/" },
  { domain: "yellow.com.au", name: "Yellow Pages", join: "https://www.yellow.com.au/" },
  { domain: "truelocal.com.au", name: "True Local", join: "https://www.truelocal.com.au/" },
  { domain: "localsearch.com.au", name: "Localsearch", join: "https://www.localsearch.com.au/" },
  { domain: "hotfrog.com.au", name: "Hotfrog", join: "https://www.hotfrog.com.au/" },
  { domain: "startlocal.com.au", name: "StartLocal", join: "https://www.startlocal.com.au/" },
  { domain: "wordofmouth.com.au", name: "Word of Mouth", join: "https://www.wordofmouth.com.au/" },
  { domain: "productreview.com.au", name: "ProductReview", join: "https://www.productreview.com.au/" },
  { domain: "hipages.com.au", name: "hipages", join: "https://hipages.com.au/" },
  { domain: "oneflare.com.au", name: "Oneflare", join: "https://www.oneflare.com.au/" },
  { domain: "serviceseeking.com.au", name: "ServiceSeeking", join: "https://www.serviceseeking.com.au/" },
];

/** The Google search that looks for the business on the listing sites. */
export const listingQuery = (name: string) => `"${name.replace(/"/g, "")}" (${LISTING_SITES.map((s) => `site:${s.domain}`).join(" OR ")})`;

export interface ListingFound {
  domain: string;
  name: string;
  /** The page Google shows for the business there, or null when none was found. */
  url: string | null;
  title: string | null;
  join: string;
}

/** Which listing sites Google shows a page for the business on (Serper web search results). */
export function listingsFound(results: { link?: unknown; title?: unknown; snippet?: unknown }[], business: string): ListingFound[] {
  return LISTING_SITES.map((site) => {
    const hit = results.find((r) => {
      const d = typeof r.link === "string" ? host(r.link) : null;
      if (!d || !(d === site.domain || d.endsWith(`.${site.domain}`))) return false;
      return namedInText(`${text(r.title) ?? ""} ${text(r.snippet, 500) ?? ""}`, business);
    });
    return { domain: site.domain, name: site.name, url: hit ? String(hit.link) : null, title: hit ? text(hit.title, 160) : null, join: site.join };
  });
}

/** Maps that can't be searched from here: links to look by hand. */
export const handChecks = (name: string, area: string | null) => {
  const q = encodeURIComponent(`${name}${area ? ` ${area}` : ""}`);
  return [
    { name: "Bing Maps", url: `https://www.bing.com/maps?q=${q}`, join: "https://www.bingplaces.com/" },
    { name: "Apple Maps", url: `https://maps.apple.com/?q=${q}`, join: "https://businessconnect.apple.com/" },
  ];
};
