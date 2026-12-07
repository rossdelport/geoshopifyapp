// Ross's Chrome extension, server side (Ross, 7 Dec 2026: "the ultimate seo/aeo/google map pack extension", for research
// and to show clients on sales calls). The extension holds no keys: it sends Ross's admin password with each request
// (routes/api.ext.tsx) and everything paid goes through Treg from here, only when Ross presses a button.
//
// - findForExtension: the Google profiles that match a typed name (Serper places, about US$0.002).
// - checkForExtension: one business against the top 3 Google Maps shows near it for a search word. Reads its whole
//   Google profile and the top 3's (DataForSEO business info, US$0.004 each), one Google Maps search from the business
//   (US$0.002) and, when Ross typed none, the search word Claude's fast model picks (the map check's `pickKeyword`).
//   About US$0.02 and 20 to 30 seconds.
//   Version 2 also reads each one's newest reviews (how many in 30 days, how many got a reply) and Google posts
//   (`activityFor`, Litescrape through Treg, US$0.00015 a look-up, about US$0.001 for all four), and how far each is
//   from where the search was made.
// - startMapForExtension: the 49-spot map, the same `heatmap.run` job as rankwithross.com.au/visibility (about
//   US$0.10). Saved as a map check tagged EXTENSION_SOURCE, so Ross isn't emailed about it and it isn't listed as a
//   lead; the extension shows the dots from /visibility?poll=<id>.
// The rules with no network in them are in lib/extension.ts.

import { Prisma } from "@prisma/client";
import db from "../db.server";
import { tregCall } from "./treg.server";
import { findBusinesses, findSuburb, pickKeyword, queueRun } from "./heatmap.server";
import { GRID, INFO_ENDPOINT, MAPS_ENDPOINT, cleanBusiness, cleanKeyword, cleanSuburb, coordinate, roundCentre, searchFrom, type Candidate } from "./heatmap";
import { REVIEWS_READ, activityChecks, emptyActivity, kmFrom, postActivity, reviewActivity, type Activity } from "./extension-tools";
import {
  EXTENSION_ERRORS,
  EXTENSION_SOURCE,
  benchmarkOf,
  cleanCid,
  cleanSpot,
  parseMapList,
  parseProfile,
  reviewsGap,
  sameBusiness,
  scoreProfile,
  type Gap,
  type Profile,
  type Scored,
} from "./extension";

const AUSTRALIA = 2036; // DataForSEO's code

type Fail = { ok: false; error: string; status: number };
const fail = (error: string, status = 422): Fail => ({ ok: false, error, status });

// ---------- Finding a business by name ----------

export type Found = Pick<Candidate, "cid" | "name" | "address" | "rating" | "reviews" | "category" | "lat" | "lng">;

export async function findForExtension(q: unknown, timeZone: unknown): Promise<{ ok: true; list: Found[] } | Fail> {
  const typed = cleanBusiness(q);
  if (!typed || typed.length < 3) return fail(EXTENSION_ERRORS.find);
  try {
    const list = await findBusinesses(typed, Date.now(), searchFrom(timeZone));
    return { ok: true, list: list.map(({ cid, name, address, rating, reviews, category, lat, lng }) => ({ cid, name, address, rating, reviews, category, lat, lng })) };
  } catch (err) {
    console.warn("[extension] a business look-up failed:", (err as Error).message);
    return fail(EXTENSION_ERRORS.google, 502);
  }
}

// ---------- One business against the top 3 ----------

export interface CheckInput {
  cid: unknown;
  /** The name from the Google Maps page, to look the business up quickly while its whole profile loads. */
  name?: unknown;
  /** Where Google Maps puts the business (from the page's address). */
  lat?: unknown;
  lng?: unknown;
  /** Ross's own search word. Empty: Claude picks one. */
  keyword?: unknown;
  /** Search from this suburb instead (a business that hides its address, or to see another suburb). */
  suburb?: unknown;
  /** Ross's browser time zone (his own state is searched first for a suburb). */
  timeZone?: unknown;
}

export type ScoredProfile = Profile & Scored & {
  place: number;
  /** Kilometres from where the search was made. Null when Google has no spot for it. */
  km: number | null;
  activity: Activity;
};

export interface CheckResult {
  ok: true;
  checkedAt: string;
  keyword: string;
  /** Where the Google Maps search was made from: the business itself, or the suburb Ross typed. */
  from: { lat: number; lng: number; suburb: string | null };
  /** The business hides its address and no suburb was given: Google's spot for it is only rough. */
  rough: boolean;
  you: ScoredProfile;
  /** The first 3 other businesses Google Maps lists there, in order. */
  rivals: ScoredProfile[];
  gap: Gap | null;
}

export const REVIEWS_ENDPOINT = "litescrape.google.maps.reviews";
export const POSTS_ENDPOINT = "litescrape.google.maps.posts";

/** How busy a Google profile is: its newest reviews and its Google posts. Never throws: a part Google didn't give is null ("?"). */
export async function activityFor(p: Pick<Profile, "featureId" | "placeId">, now = new Date()): Promise<Activity> {
  const id: Record<string, string> | null = p.featureId ? { data_id: p.featureId } : p.placeId ? { place_id: p.placeId } : null;
  if (!id) return emptyActivity();
  const get = (endpoint: string, query: Record<string, string | number>) =>
    tregCall(endpoint, { method: "GET", query: { ...query, gl: "au", hl: "en" }, timeoutMs: 30_000, shopId: null }).catch((err) => {
      console.warn(`[extension] ${endpoint} failed:`, (err as Error).message);
      return null;
    });
  const [reviews, posts] = await Promise.all([
    get(REVIEWS_ENDPOINT, { ...id, sort_by: "newestFirst", num: REVIEWS_READ }),
    p.featureId ? get(POSTS_ENDPOINT, { data_id: p.featureId }) : Promise.resolve(null),
  ]);
  return { ...emptyActivity(), ...(reviewActivity(reviews, now) ?? {}), ...(postActivity(posts, now) ?? {}) };
}

/** Google's whole profile for one business, or null when Google didn't answer. */
async function profileOf(cid: string): Promise<Profile | null> {
  try {
    const raw = await tregCall(INFO_ENDPOINT, { body: [{ keyword: `cid:${cid}`, location_code: AUSTRALIA, language_code: "en" }], timeoutMs: 60_000, shopId: null });
    return parseProfile(raw);
  } catch (err) {
    console.warn("[extension] a profile look-up failed:", (err as Error).message);
    return null;
  }
}

/** Google Maps' list for a search word from one spot, tried twice. Null when Google didn't answer. */
export async function mapList(keyword: string, spot: { lat: number; lng: number }): Promise<Profile[] | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await tregCall(MAPS_ENDPOINT, {
        body: [{ keyword, location_coordinate: coordinate(spot), language_code: "en", depth: GRID.depth }],
        timeoutMs: 40_000,
        shopId: null,
      });
      return parseMapList(raw);
    } catch (err) {
      if (attempt) console.warn("[extension] a Google Maps search failed:", (err as Error).message);
    }
  }
  return null;
}

export async function checkForExtension(input: CheckInput, now = new Date()): Promise<CheckResult | Fail> {
  const cid = cleanCid(input.cid);
  if (!cid) return fail(EXTENSION_ERRORS.cid);
  const name = cleanBusiness(input.name);
  const given = cleanKeyword(input.keyword);
  const suburb = cleanSuburb(input.suburb);
  const near = searchFrom(input.timeZone);
  const pageSpot = cleanSpot(input.lat, input.lng);

  // The whole profile takes 15 to 20 seconds, so it starts first. A quick look-up by name gives Google's category
  // for the search word in the meantime.
  const whole = profileOf(cid);
  const quick: Promise<Candidate | null> = name
    ? findBusinesses(name, now.getTime(), near)
        .then((list) => list.find((c) => c.cid === cid) ?? null)
        .catch(() => null)
    : Promise.resolve(null);

  const keywordP: Promise<string> = given
    ? Promise.resolve(given)
    : quick.then(async (q) => {
        const p = q ?? (await whole);
        const business = p?.name ?? name ?? "";
        return pickKeyword({ business, query: business, category: p?.category ?? null, address: p?.address ?? null, cid });
      });

  let from: { lat: number; lng: number } | null = null;
  if (suburb) {
    const spot = await findSuburb(suburb, near).catch(() => undefined);
    if (spot === undefined) return fail(EXTENSION_ERRORS.google, 502);
    if (spot === null) return fail(EXTENSION_ERRORS.noSuburb);
    from = roundCentre(spot.lat, spot.lng);
  } else if (pageSpot) {
    from = pageSpot;
  } else {
    const q = await quick;
    const p = q?.lat != null && q.lng != null ? q : await whole;
    if (p?.lat != null && p.lng != null) from = { lat: p.lat, lng: p.lng };
  }
  if (!from) return (await whole) ? fail(EXTENSION_ERRORS.noSpot) : fail(EXTENSION_ERRORS.notFound);

  const keyword = await keywordP;
  const list = await mapList(keyword, from);
  if (!list) return fail(EXTENSION_ERRORS.google, 502);

  const me = { cid, placeId: null };
  const others = list.filter((p) => !sameBusiness(p, me)).slice(0, 3);
  const listed = list.find((p) => sameBusiness(p, me)) ?? null;
  // Each of the top 3's whole profile (about words, services) and how busy each profile is, side by side; Google Maps'
  // list row if a profile fails. The business's own reviews start as soon as its profile (or list row) gives its id.
  const mineActivity = whole.then((p) => activityFor(p ?? listed ?? { featureId: null, placeId: null }, now));
  const [mine, ...theirs] = await Promise.all([whole, ...others.map((o) => (o.cid ? profileOf(o.cid) : Promise.resolve(null)))]);
  const [myActivity, ...theirActivity] = await Promise.all([mineActivity, ...others.map((o, i) => activityFor(theirs[i] ?? o, now))]);
  const you = mine ?? listed;
  if (!you) return fail(EXTENSION_ERRORS.notFound);
  const rivals = others.map((o, i) => theirs[i] ?? o);

  const placeOf = (p: Profile) => list.findIndex((l) => sameBusiness(l, p)) + 1;
  const bench = benchmarkOf(rivals);
  const scored = (p: Profile, activity: Activity): ScoredProfile => ({ ...p, ...scoreProfile(p, bench), place: placeOf(p), km: kmFrom(p, from), activity });
  const mineScored = scored({ ...you, cid }, myActivity);
  return {
    ok: true,
    checkedAt: now.toISOString(),
    keyword,
    from: { ...from, suburb: suburb ?? null },
    rough: !suburb && !you.address,
    // Tips about recent reviews, replies and posts are worth no points: the score stays as its README says.
    you: { ...mineScored, checks: [...mineScored.checks, ...activityChecks(myActivity, now)] },
    rivals: rivals.map((r, i) => scored(r, theirActivity[i])),
    gap: reviewsGap({ ...you, cid }, list[0] ?? null),
  };
}

// ---------- The 49-spot map ----------

export interface MapInput {
  cid: unknown;
  name: unknown;
  keyword: unknown;
  lat: unknown;
  lng: unknown;
  address?: unknown;
  category?: unknown;
  rating?: unknown;
  reviews?: unknown;
  suburb?: unknown;
}

const short = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** Start the 49 searches around a spot (the same job as the free map check). No daily limits: Ross pressed it. */
export async function startMapForExtension(input: MapInput, now = new Date()): Promise<{ ok: true; id: string } | Fail> {
  const cid = cleanCid(input.cid);
  const name = cleanBusiness(input.name);
  const keyword = cleanKeyword(input.keyword);
  const spot = cleanSpot(input.lat, input.lng);
  if (!cid || !name) return fail(EXTENSION_ERRORS.cid);
  if (!keyword || !spot) return fail(EXTENSION_ERRORS.generic);
  const row = await db.heatmapCheck.create({
    data: {
      firstName: "Ross",
      phone: "extension",
      query: name,
      keyword,
      status: "queued",
      consentText: "Run by Ross from the Rank with Ross Chrome extension.",
      utmSource: EXTENSION_SOURCE,
      cid,
      business: name,
      address: short(input.address, 200),
      category: short(input.category, 80),
      rating: typeof input.rating === "number" && Number.isFinite(input.rating) ? input.rating : null,
      reviews: count(input.reviews),
      suburb: cleanSuburb(input.suburb),
      lat: spot.lat,
      lng: spot.lng,
      candidates: Prisma.DbNull,
    },
  });
  await queueRun(row.id, {}, now);
  return { ok: true, id: row.id };
}
