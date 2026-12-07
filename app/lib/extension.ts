// Ross's Chrome extension (Ross, 7 Dec 2026: "the ultimate seo/aeo/google map pack extension", for his own research
// and to show clients on sales calls; the extension's own code is in the rossdelport/rank-with-ross-extension repo).
// These are the rules with no database or network in them: reading a Google profile, the profile score out of 100
// with what is missing, and the reviews gap to number 1. The server side is lib/extension.server.ts, the address
// routes/api.ext.tsx.
//
// The score is ours, not Google's. It counts how complete and strong a profile is, from the things Google's own
// "Tips to improve your local ranking" page asks for (complete details, hours, photos, reviews and their stars,
// a verified owner). It never says where a business will rank: distance and the search itself matter too.

/** The Rank with Ross utm_source on a map started from the extension: Ross isn't emailed about it, and it isn't a lead. */
export const EXTENSION_SOURCE = "rwr-extension";

export const EXTENSION_ERRORS = {
  generic: "Something went wrong. Please try again.",
  noKey: "Type your admin password in the extension’s settings.",
  cid: "Open a business on Google Maps first.",
  find: "Type at least 3 letters of the business name.",
  google: "Google didn’t answer. Please try again in a minute.",
  notFound: "Google didn’t give us this business. Open it on Google Maps and try again.",
  noSuburb: "We couldn’t find that suburb. Check the spelling, like Joondalup or Earlwood.",
  noSpot: "We don’t know where this business is. Type the suburb it’s in.",
};

/** One Google business profile, as the extension shows it. */
export interface Profile {
  cid: string | null;
  placeId: string | null;
  /** Google Maps' "0x...:0x..." id, which the reviews and posts look-ups use. */
  featureId?: string | null;
  name: string;
  category: string | null;
  extraCategories: string[];
  /** Null when the business hides its address (it goes to its customers). */
  address: string | null;
  phone: string | null;
  website: string | null;
  /** Its "About" words. Null: none written, or we couldn't read them (see `full`). */
  description: string | null;
  /** How many services it lists. */
  services: number;
  photos: number | null;
  claimed: boolean | null;
  rating: number | null;
  reviews: number;
  hours: boolean;
  bookingLink: boolean;
  lat: number | null;
  lng: number | null;
  /** False when only Google Maps' list was read, not the whole profile: the about words and services are unknown. */
  full: boolean;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, max = 300): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const stars = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n * 10) / 10;
};

/** Does Google's timetable have any opening hours in it? */
function hasHours(workTime: unknown): boolean {
  const w = workTime as { work_hours?: { timetable?: Record<string, unknown> | null } | null; timetable?: Record<string, unknown> | null } | null;
  const table = w?.work_hours?.timetable ?? w?.timetable ?? null;
  return Boolean(table && Object.values(table).some((day) => Array.isArray(day) && day.length > 0));
}

/** A website link as the profile shows it, without the tracking tags owners add for their own reports. */
function cleanWebsite(v: unknown): string | null {
  const s = text(v, 500);
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith("google.com")) return null; // Google's own redirect, not a website
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return null;
  }
}

/** One business, from Google's whole-profile answer or from one row of a Google Maps list (DataForSEO, both). */
function toProfile(it: Record<string, unknown>, full: boolean): Profile | null {
  const name = text(it?.title, 160);
  if (!name) return null;
  const rating = it.rating as { value?: unknown; votes_count?: unknown } | null;
  const extra = Array.isArray(it.additional_categories) ? (it.additional_categories as unknown[]).map((c) => text(c, 80)).filter((c): c is string => Boolean(c)) : [];
  const lat = num(it.latitude);
  const lng = num(it.longitude);
  return {
    cid: text(it.cid, 40),
    placeId: text(it.place_id, 80),
    featureId: text(it.feature_id, 80),
    name,
    category: text(it.category, 80),
    // "Service establishment" is a label Google adds to many service businesses; it isn't a category anyone chose.
    extraCategories: extra.filter((c) => c !== "Service establishment").slice(0, 20),
    address: text(it.address, 200),
    phone: text(it.phone, 40),
    website: cleanWebsite(it.url),
    description: full ? text(it.description, 1000) : null,
    services: full && Array.isArray(it.services) ? it.services.length : 0,
    photos: num(it.total_photos),
    claimed: typeof it.is_claimed === "boolean" ? it.is_claimed : null,
    rating: stars(rating?.value),
    reviews: Math.max(0, Math.round(num(rating?.votes_count) ?? 0)),
    hours: hasHours(it.work_time ?? it.work_hours),
    bookingLink: Boolean(text(it.book_online_url, 500)),
    lat: lat !== null && lng !== null ? lat : null,
    lng: lat !== null && lng !== null ? lng : null,
    full,
  };
}

/** Google's whole-profile answer (DataForSEO business info, by cid). Null when Google gave nothing. */
export function parseProfile(raw: unknown): Profile | null {
  const task = (raw as { tasks?: { result?: { items?: Record<string, unknown>[] | null }[] | null }[] })?.tasks?.[0];
  const item = task?.result?.[0]?.items?.[0];
  return item ? toProfile(item, true) : null;
}

/** Google Maps' list for one search from one spot, in order (DataForSEO maps). Throws when the search failed. */
export function parseMapList(raw: unknown): Profile[] {
  const task = (raw as { tasks?: { status_code?: number; status_message?: string; result?: { items?: Record<string, unknown>[] | null }[] | null }[] })?.tasks?.[0];
  if (!task || task.status_code !== 20000) throw new Error(`Google Maps search failed: ${task?.status_message ?? "no answer"}`);
  const out: Profile[] = [];
  for (const it of task.result?.[0]?.items ?? []) {
    if (it?.type !== "maps_search") continue;
    const p = toProfile(it, false);
    if (p) out.push(p);
  }
  return out.slice(0, 20);
}

export const sameBusiness = (a: Pick<Profile, "cid" | "placeId">, b: Pick<Profile, "cid" | "placeId">) =>
  Boolean((a.cid && a.cid === b.cid) || (a.placeId && a.placeId === b.placeId));

// ---------- The score ----------

/** One line of the score: what we looked at, what the profile has, and what to do when it isn't full marks. */
export interface Check {
  key: string;
  label: string;
  points: number;
  max: number;
  /** What the profile has, in a few words: "128 photos". */
  have: string;
  /** What to do about it, when it isn't full marks. Null for full marks or when we couldn't read it. */
  tip: string | null;
  /** True when we couldn't read this part of the profile (counted as 0 and shown as "?"). */
  unknown?: boolean;
}

export interface Scored {
  score: number;
  checks: Check[];
}

/** What the top 3 near the business have, so the tips can say what "good" looks like there. */
export interface Benchmark {
  /** Average reviews of the top 3, or null when there's no top 3. */
  avgReviews: number | null;
  mostPhotos: number | null;
  mostCategories: number | null;
}

export function benchmarkOf(rivals: Profile[]): Benchmark {
  if (!rivals.length) return { avgReviews: null, mostPhotos: null, mostCategories: null };
  const photos = rivals.map((r) => r.photos).filter((n): n is number => n !== null);
  return {
    avgReviews: Math.round(rivals.reduce((a, r) => a + r.reviews, 0) / rivals.length),
    mostPhotos: photos.length ? Math.max(...photos) : null,
    mostCategories: Math.max(...rivals.map((r) => r.extraCategories.length)),
  };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;

/** The profile score out of 100, and every line of it. The weights add up to 100. */
export function scoreProfile(p: Profile, bench: Benchmark): Scored {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);

  add({
    key: "claimed",
    label: "Owner has claimed it",
    max: 10,
    points: p.claimed ? 10 : 0,
    have: p.claimed === null ? "?" : p.claimed ? "Yes" : "No",
    tip: p.claimed === false ? "Nobody has claimed this profile, so the owner can’t change it. Claim it on Google." : null,
    ...(p.claimed === null ? { unknown: true } : {}),
  });

  const reviewGoal = bench.avgReviews && bench.avgReviews > 0 ? bench.avgReviews : 100;
  add({
    key: "reviews",
    label: "Number of reviews",
    max: 23,
    points: Math.round(23 * Math.min(1, p.reviews / reviewGoal)),
    have: plural(p.reviews, "review"),
    tip:
      p.reviews >= reviewGoal
        ? null
        : bench.avgReviews
          ? `Get more reviews from real customers. The top 3 here have ${plural(bench.avgReviews, "review")} on average.`
          : "Get more reviews from real customers.",
  });

  const r = p.rating;
  add({
    key: "rating",
    label: "Star rating",
    max: 10,
    points: r === null || !p.reviews ? 0 : r >= 4.7 ? 10 : r >= 4.3 ? 7 : r >= 4 ? 4 : 0,
    have: r === null || !p.reviews ? "No stars yet" : `${r.toFixed(1)} stars`,
    tip: r !== null && p.reviews && r >= 4.7 ? null : "Ask happy customers for reviews, and reply to every review.",
  });

  const photos = p.photos;
  add({
    key: "photos",
    label: "Photos",
    max: 12,
    points: photos === null ? 0 : photos >= 50 ? 12 : photos >= 20 ? 8 : photos >= 5 ? 4 : 0,
    have: photos === null ? "?" : plural(photos, "photo"),
    tip:
      photos === null || photos >= 50
        ? null
        : `Add photos of real jobs. Aim for 50 or more${bench.mostPhotos && bench.mostPhotos > photos ? `. One of the top 3 has ${plural(bench.mostPhotos, "photo")}` : ""}.`,
    ...(photos === null ? { unknown: true } : {}),
  });

  const cats = p.extraCategories.length;
  add({
    key: "categories",
    label: "Extra categories",
    max: 10,
    points: cats >= 3 ? 10 : cats >= 1 ? 5 : 0,
    have: cats ? `${cats} extra` : "None",
    tip:
      cats >= 3
        ? null
        : `Add extra categories for the other jobs you do${bench.mostCategories && bench.mostCategories > cats ? `. One of the top 3 has ${bench.mostCategories}` : ""}.`,
  });

  if (p.full) {
    const words = p.description?.length ?? 0;
    add({
      key: "description",
      label: "About the business",
      max: 8,
      points: words >= 250 ? 8 : words > 0 ? 4 : 0,
      have: words >= 250 ? "Written" : words > 0 ? "Very short" : "None",
      tip: words >= 250 ? null : "Write what you do and where you work. Google allows up to 750 characters.",
    });
    add({
      key: "services",
      label: "Services listed",
      max: 8,
      points: p.services >= 10 ? 8 : p.services >= 1 ? 4 : 0,
      have: p.services ? plural(p.services, "service") : "None",
      tip: p.services >= 10 ? null : "List every job you do as a service.",
    });
  } else {
    add({ key: "description", label: "About the business", max: 8, points: 0, have: "?", tip: null, unknown: true });
    add({ key: "services", label: "Services listed", max: 8, points: 0, have: "?", tip: null, unknown: true });
  }

  add({ key: "website", label: "Website link", max: 8, points: p.website ? 8 : 0, have: p.website ? "Yes" : "No", tip: p.website ? null : "Add the website link." });
  add({ key: "phone", label: "Phone number", max: 6, points: p.phone ? 6 : 0, have: p.phone ? "Yes" : "No", tip: p.phone ? null : "Add a phone number." });
  add({ key: "hours", label: "Opening hours", max: 5, points: p.hours ? 5 : 0, have: p.hours ? "Yes" : "No", tip: p.hours ? null : "Add opening hours." });

  return { score: Math.min(100, checks.reduce((a, c) => a + c.points, 0)), checks };
}

// ---------- The reviews gap ----------

export interface Gap {
  /** How many more reviews to match number 1 (0 when they are number 1 or already have more). */
  more: number;
  line: string;
}

/** "You need 85 more reviews to match Bayside Plumbing, number 1 here." Only what the counts say. */
export function reviewsGap(you: Profile, first: Profile | null): Gap | null {
  if (!first) return null;
  if (sameBusiness(you, first)) return { more: 0, line: "Google shows you number 1 here." };
  const more = first.reviews - you.reviews;
  if (more > 0) return { more, line: `You need ${plural(more, "more review")} to match ${first.name}, number 1 here.` };
  return { more: 0, line: `You already have more reviews than ${first.name}, number 1 here.` };
}

// ---------- What the extension sends ----------

/** Google's id for a business (the "cid"): digits only. */
export function cleanCid(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
  return /^\d{3,25}$/.test(s) ? s : null;
}

/** A spot on the map, or null. */
export function cleanSpot(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const a = typeof lat === "string" ? Number(lat) : lat;
  const b = typeof lng === "string" ? Number(lng) : lng;
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 85 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { lat: Math.round(a * 1e6) / 1e6, lng: Math.round(b * 1e6) / 1e6 };
}
