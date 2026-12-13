// Version 2 of Ross's Chrome extension, server side (Ross, 7 Dec 2026: "can you now please build the other things we
// spoke about that would make this the ultimate tool please"). Each of these runs only when Ross presses its button in
// the extension (routes/api.ext.tsx), and everything paid goes through Treg from here. The rules are in
// lib/extension-tools.ts.
//
// - siteForExtension: the business's website: title, description, heading, phone at the top, tap to call, fits a phone,
//   speed on a phone (Google Lighthouse through DataForSEO, about US$0.005), the business details code and whether it
//   matches the Google profile, AI crawlers, and its service and suburb pages (Claude's fast model sorts the sitemap).
// - aiForExtension: asks ChatGPT, Gemini and Google's AI "best <trade> in <suburb>" and shows who each one names and
//   which websites they used (about US$0.01).
// - areaForExtension: Google Maps from any suburb (or the spot of a Google Maps search page): all 20 businesses, how
//   far each is, why the top 3 are there, the weak profiles worth a call, and Google's AI answer (about US$0.005).
// - listingsForExtension: which listing sites Google shows the business on (one Google search, US$0.002).
// - saveLeadForExtension: keeps a business in Admin > Leads.

import db from "../db.server";
import { askJson, aiConfigured } from "./ai.server";
import { safeFetch } from "./check.server";
import { tregCall, askEngine } from "./treg.server";
import { findSuburb } from "./heatmap.server";
import { cleanBusiness, cleanKeyword, cleanSuburb, searchFrom } from "./heatmap";
import { readPage } from "./site-check";
import { checkRobots } from "./robots";
import { robotsFetch } from "./robots.server";
import { EXTENSION_ERRORS, cleanCid, cleanSpot, type Profile } from "./extension";
import { mapList } from "./extension.server";
import {
  AI_ENGINES,
  AI_ENGINE_LABELS,
  aiQuestion,
  aiSites,
  guessPageKinds,
  handChecks,
  hasTelLink,
  hasViewport,
  isNamed,
  kmFrom,
  listingQuery,
  listingsFound,
  namedInText,
  parseLighthouse,
  phoneAtTop,
  readSchema,
  siteItems,
  sitemapUrls,
  weakFlags,
  whyChips,
  type AiEngine,
  type AiSite,
  type ListingFound,
  type SiteItem,
} from "./extension-tools";
import { z } from "zod";

export const SPEED_ENDPOINT = "dataforseo.x.on-page-lighthouse-live-json";
export const SEARCH_ENDPOINT = "serper.web.search";

type Fail = { ok: false; error: string; status: number };
const fail = (error: string, status = 422): Fail => ({ ok: false, error, status });

export const TOOL_ERRORS = {
  noSite: "This business has no website on its Google profile. Type one to check it.",
  site: "We couldn’t open that website. Check the address and try again.",
  trade: "Type a search word, like plumber.",
  place: "Type a suburb, like Earlwood.",
  ai: "The AI tools didn’t answer. Please try again in a minute.",
};

// ---------- The website check ----------

export interface SiteInput {
  website: unknown;
  name: unknown;
  phone?: unknown;
  services?: unknown;
}

export interface SiteResult {
  ok: true;
  checkedAt: string;
  url: string;
  items: SiteItem[];
  passed: number;
  total: number;
}

const short = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** A website address as typed or as the profile shows it ("dialupplumbing.com.au"), made into a full https address. */
export function cleanWebsite(raw: unknown): string | null {
  const s = short(raw, 300);
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (!/\./.test(u.hostname) || u.username || u.password || (u.port && u.port !== "443" && u.port !== "80")) return null;
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gclid|fbclid)/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return null;
  }
}

async function speedOf(url: string): Promise<{ score: number; lcpSeconds: number | null } | null> {
  try {
    const raw = await tregCall(SPEED_ENDPOINT, { body: [{ url, for_mobile: true, categories: ["performance"] }], timeoutMs: 90_000, shopId: null });
    return parseLighthouse(raw);
  } catch (err) {
    console.warn("[extension] the speed check failed:", (err as Error).message);
    return null;
  }
}

async function blockedAiBots(origin: string): Promise<string[] | null> {
  try {
    const res = await robotsFetch(`${origin}/robots.txt`);
    if (res.status >= 200 && res.status < 300) {
      const { bots } = checkRobots(res.text, [{ label: "home page", path: "/" }]);
      return bots.filter((b) => b.blocked.length && b.level !== "info").map((b) => b.name);
    }
    return res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 403 && res.status !== 429 ? [] : null;
  } catch {
    return null;
  }
}

/** The site's own page addresses: from its sitemap, else the links on its home page. */
async function siteAddresses(origin: string, homeHtml: string): Promise<string[]> {
  const read = async (url: string) => {
    try {
      const r = await safeFetch(url, "application/xml,text/xml,*/*;q=0.5", { timeoutMs: 8_000, maxRedirects: 3, maxBytes: 3_000_000 });
      return r.status >= 200 && r.status < 300 ? r.text : null;
    } catch {
      return null;
    }
  };
  const host = new URL(origin).hostname.replace(/^www\./, "");
  const own = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, "") === host;
    } catch {
      return false;
    }
  };
  let pages: string[] = [];
  for (const first of ["/sitemap.xml", "/sitemap_index.xml", "/wp-sitemap.xml"]) {
    const xml = await read(`${origin}${first}`);
    if (!xml) continue;
    const top = sitemapUrls(xml);
    pages = top.pages;
    // A sitemap index: read the child sitemaps for pages and posts, at most 4.
    const kids = top.sitemaps.filter((u) => !/(image|video|author|tag|category|product)/i.test(u)).slice(0, 4);
    for (const xmlKid of await Promise.all(kids.map(read))) if (xmlKid) pages.push(...sitemapUrls(xmlKid).pages);
    if (pages.length) break;
  }
  if (!pages.length) {
    for (const m of homeHtml.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
      try {
        pages.push(new URL(m[1], origin).toString());
      } catch {
        /* not an address */
      }
    }
  }
  return [...new Set(pages.filter(own))].slice(0, 600);
}

const KindsSchema = z.object({ services: z.array(z.string()), suburbs: z.array(z.string()) });

/** Which pages are about one service, and which about one suburb or area. Claude's fast model, else the address alone. */
async function pageKinds(urls: string[], name: string): Promise<{ services: string[]; suburbs: string[] }> {
  if (!urls.length) return { services: [], suburbs: [] };
  if (!aiConfigured()) return guessPageKinds(urls);
  const paths = [...new Set(urls.map((u) => new URL(u).pathname))].slice(0, 300);
  try {
    const out = await askJson({
      schema: KindsSchema,
      tier: "fast",
      label: "extension-site-pages",
      style: false,
      shopId: null,
      maxTokens: 4000,
      system:
        "You sort a local business website's page addresses. A service page is about one job or service the business does (like /blocked-drains or /services/hot-water). A suburb page is about one suburb, town or area it works in (like /plumber-earlwood or /areas/gladesville). Blog posts, the home page, contact, about, reviews, galleries and policy pages are neither. Only copy paths from the list, exactly as given.",
      prompt: `Business: ${name}\n\nPage paths:\n${paths.join("\n")}\n\nReturn the service page paths and the suburb page paths.`,
    });
    const known = new Set(paths);
    return { services: out.services.filter((p) => known.has(p)).slice(0, 100), suburbs: out.suburbs.filter((p) => known.has(p)).slice(0, 100) };
  } catch (err) {
    console.warn("[extension] sorting the pages failed:", (err as Error).message);
    return guessPageKinds(urls);
  }
}

export async function siteForExtension(input: SiteInput, now = new Date()): Promise<SiteResult | Fail> {
  const url = cleanWebsite(input.website);
  if (!url) return fail(TOOL_ERRORS.noSite);
  const name = cleanBusiness(input.name) ?? new URL(url).hostname;
  const phone = short(input.phone, 40);
  const services = typeof input.services === "number" && Number.isFinite(input.services) ? Math.max(0, Math.round(input.services)) : 0;

  let home: { status: number; url: string; text: string };
  try {
    home = await safeFetch(url);
  } catch {
    return fail(TOOL_ERRORS.site, 502);
  }
  if (home.status < 200 || home.status >= 400 || !home.text) return fail(TOOL_ERRORS.site, 502);
  const origin = new URL(home.url).origin;
  const page = readPage(home.text, home.url);

  const [speed, aiBlocked, kinds] = await Promise.all([
    speedOf(home.url),
    blockedAiBots(origin),
    siteAddresses(origin, home.text).then((urls) => (urls.length ? pageKinds(urls, name) : null)),
  ]);
  const items = siteItems(
    {
      url: home.url,
      title: page.title,
      description: page.description,
      h1s: page.h1s,
      viewport: hasViewport(home.text),
      telLink: hasTelLink(home.text),
      phoneTop: phoneAtTop(home.text, phone),
      pagePhone: page.phone,
      schema: readSchema(home.text),
      speed,
      aiBlocked,
      servicePages: kinds ? kinds.services : null,
      suburbPages: kinds ? kinds.suburbs : null,
    },
    { name, phone, services },
  );
  const known = items.filter((i) => i.ok !== null);
  return { ok: true, checkedAt: now.toISOString(), url: home.url, items, passed: known.filter((i) => i.ok).length, total: known.length };
}

// ---------- The AI check ----------

export interface AiInput {
  name: unknown;
  website?: unknown;
  trade: unknown;
  place: unknown;
}

export interface AiEngineResult {
  engine: AiEngine;
  label: string;
  /** False when the tool didn't answer at all. */
  answered: boolean;
  /** True when Google showed no AI answer for this search. */
  none: boolean;
  /** The businesses it named, in order (at most 10). */
  names: string[];
  /** Where it named the business (1 = first), or null when it didn't. */
  you: number | null;
  /** Named it, when we couldn't read the names out (no AI to read the answer). */
  mentioned: boolean;
  sources: number;
}

export interface AiResult {
  ok: true;
  checkedAt: string;
  question: string;
  engines: AiEngineResult[];
  sites: AiSite[];
}

const NamesSchema = z.object({ answers: z.array(z.object({ id: z.string(), names: z.array(z.string()) })) });

/** The businesses each answer recommends, in order. Null when there's no AI to read them. */
export async function namesIn(answers: { id: string; text: string }[]): Promise<Map<string, string[]> | null> {
  if (!aiConfigured() || !answers.length) return null;
  try {
    const out = await askJson({
      schema: NamesSchema,
      tier: "fast",
      label: "extension-ai-names",
      style: false,
      shopId: null,
      maxTokens: 2000,
      system:
        "You read AI answers to a question about local businesses. For each answer, list the business names it recommends or names as options, in the order they appear, exactly as written. Leave out websites, directories, apps and people's names. An answer that names no business gets an empty list.",
      prompt: answers.map((a) => `<answer id="${a.id}">\n${a.text.slice(0, 6000)}\n</answer>`).join("\n\n"),
    });
    return new Map(out.answers.map((a) => [a.id, a.names.map((n) => n.trim()).filter(Boolean).slice(0, 10)]));
  } catch (err) {
    console.warn("[extension] reading the AI answers failed:", (err as Error).message);
    return null;
  }
}

export async function aiForExtension(input: AiInput, now = new Date()): Promise<AiResult | Fail> {
  const name = cleanBusiness(input.name);
  const trade = cleanKeyword(input.trade);
  const place = cleanSuburb(input.place);
  if (!name) return fail(EXTENSION_ERRORS.cid);
  if (!trade) return fail(TOOL_ERRORS.trade);
  if (!place) return fail(TOOL_ERRORS.place);
  const question = aiQuestion(trade, place);
  const got = await Promise.allSettled(AI_ENGINES.map((e) => askEngine(e, question, "AU")));
  if (got.every((g) => g.status === "rejected")) return fail(TOOL_ERRORS.ai, 502);
  const texts = got.flatMap((g, i) => (g.status === "fulfilled" && g.value.text ? [{ id: AI_ENGINES[i], text: g.value.text }] : []));
  const names = await namesIn(texts);
  const engines: AiEngineResult[] = AI_ENGINES.map((engine, i) => {
    const g = got[i];
    const answer = g.status === "fulfilled" ? g.value : null;
    const list = names?.get(engine) ?? [];
    const textNamed = Boolean(answer?.text && namedInText(answer.text, name));
    const you = isNamed(list, name);
    return {
      engine,
      label: AI_ENGINE_LABELS[engine],
      answered: Boolean(answer),
      none: Boolean(answer && (answer.empty || !answer.text)),
      names: list,
      you,
      mentioned: you !== null || textNamed,
      sources: answer?.sources.length ?? 0,
    };
  });
  const sites = aiSites(
    got.map((g) => (g.status === "fulfilled" ? g.value.sources : [])),
    short(input.website, 300),
  );
  return { ok: true, checkedAt: now.toISOString(), question, engines, sites };
}

// ---------- Any area ----------

export interface AreaInput {
  keyword: unknown;
  suburb?: unknown;
  lat?: unknown;
  lng?: unknown;
  timeZone?: unknown;
}

export interface AreaRow extends Profile {
  place: number;
  km: number | null;
  why: string[];
  weak: string[];
  /** Named in Google's AI answer for the same search. */
  inAi: boolean;
}

export interface AreaResult {
  ok: true;
  checkedAt: string;
  keyword: string;
  from: { lat: number; lng: number; suburb: string | null };
  list: AreaRow[];
  ai: { shown: boolean; answered: boolean; sites: AiSite[] };
}

export async function areaForExtension(input: AreaInput, now = new Date()): Promise<AreaResult | Fail> {
  const keyword = cleanKeyword(input.keyword);
  if (!keyword) return fail(TOOL_ERRORS.trade);
  const suburb = cleanSuburb(input.suburb);
  let from = cleanSpot(input.lat, input.lng);
  if (!from) {
    if (!suburb) return fail(TOOL_ERRORS.place);
    const spot = await findSuburb(suburb, searchFrom(input.timeZone)).catch(() => undefined);
    if (spot === undefined) return fail(EXTENSION_ERRORS.google, 502);
    if (spot === null) return fail(EXTENSION_ERRORS.noSuburb);
    from = spot;
  }
  const aiSearch = suburb && !keyword.toLowerCase().includes(suburb.toLowerCase()) ? `${keyword} ${suburb}` : keyword;
  const [list, ai] = await Promise.all([mapList(keyword, from), askEngine("aio", aiSearch, "AU").catch(() => null)]);
  if (!list) return fail(EXTENSION_ERRORS.google, 502);
  const aiText = ai?.text ?? "";
  return {
    ok: true,
    checkedAt: now.toISOString(),
    keyword,
    from: { ...from, suburb: suburb ?? null },
    list: list.map((p, i) => {
      const km = kmFrom(p, from);
      return { ...p, place: i + 1, km, why: whyChips({ ...p, km }, keyword), weak: weakFlags(p), inAi: Boolean(aiText && namedInText(aiText, p.name)) };
    }),
    ai: { shown: Boolean(aiText), answered: Boolean(ai), sites: aiSites([ai?.sources ?? []], null) },
  };
}

// ---------- Listing sites ----------

export interface ListingsResult {
  ok: true;
  checkedAt: string;
  found: ListingFound[];
  byHand: { name: string; url: string; join: string }[];
}

export async function listingsForExtension(input: { name: unknown; area?: unknown }, now = new Date()): Promise<ListingsResult | Fail> {
  const name = cleanBusiness(input.name);
  if (!name) return fail(EXTENSION_ERRORS.cid);
  let organic: { link?: unknown; title?: unknown; snippet?: unknown }[];
  try {
    const raw = (await tregCall(SEARCH_ENDPOINT, { body: { q: listingQuery(name), gl: "au", hl: "en", num: 30 }, timeoutMs: 20_000, shopId: null })) as { organic?: unknown };
    organic = Array.isArray(raw?.organic) ? (raw.organic as typeof organic) : [];
  } catch (err) {
    console.warn("[extension] the listings search failed:", (err as Error).message);
    return fail(EXTENSION_ERRORS.google, 502);
  }
  return { ok: true, checkedAt: now.toISOString(), found: listingsFound(organic, name), byHand: handChecks(name, cleanSuburb(input.area)) };
}

// ---------- Saving a lead ----------

export interface LeadInput {
  cid: unknown;
  name: unknown;
  phone?: unknown;
  website?: unknown;
  address?: unknown;
  category?: unknown;
  rating?: unknown;
  reviews?: unknown;
  keyword?: unknown;
  area?: unknown;
  place?: unknown;
  score?: unknown;
  flags?: unknown;
  note?: unknown;
}

const whole = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : null);

export async function saveLeadForExtension(input: LeadInput): Promise<{ ok: true; id: string; saved: "new" | "updated" } | Fail> {
  const cid = cleanCid(input.cid);
  const name = cleanBusiness(input.name);
  if (!cid || !name) return fail(EXTENSION_ERRORS.cid);
  const flags = Array.isArray(input.flags) ? input.flags.filter((f): f is string => typeof f === "string").map((f) => f.slice(0, 60)).slice(0, 8).join(" · ") : null;
  const data = {
    name,
    phone: short(input.phone, 40),
    website: short(input.website, 300),
    address: short(input.address, 200),
    category: short(input.category, 80),
    rating: typeof input.rating === "number" && Number.isFinite(input.rating) && input.rating >= 0 && input.rating <= 5 ? input.rating : null,
    reviews: whole(input.reviews, 10_000_000),
    keyword: cleanKeyword(input.keyword),
    area: cleanSuburb(input.area),
    place: whole(input.place, 100),
    score: whole(input.score, 100),
    flags: flags || null,
    ...(short(input.note, 1000) ? { note: short(input.note, 1000) } : {}),
  };
  const before = await db.extLead.findUnique({ where: { cid }, select: { id: true } });
  const row = await db.extLead.upsert({ where: { cid }, create: { cid, ...data }, update: data, select: { id: true } });
  return { ok: true, id: row.id, saved: before ? "updated" : "new" };
}
