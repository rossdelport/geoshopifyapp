// The free Tradie Growth Score at rankwithross.com.au/free-scan (Ross's brief, 13 Dec 2026: "Build a mobile-first paid
// traffic funnel ... for Australian tradies and home service businesses"). Someone finds their business on Google,
// gives their first name and mobile, and we check four things a customer meets before they ring: the website and
// follow-up, Google Maps, reviews and AI answers. Each is worth 25 points.
//
// These are the rules with no database or network in them: the mobile number, the score and every line of it, and what
// the page may see. The work is in lib/free-scan.server.ts, the page in app/home/free-scan.html.
//
// The score is ours, not Google's, and a snapshot of one day's checks. Rules it keeps (Ross's brief):
// - A part we couldn't check is "unknown", never 0. A full /100 only shows when every part was checked.
// - Something we checked and found missing (no reviews yet, no website on the Google profile) is a real 0.
// - The points are added exactly and the total is rounded once.
// - Two lines can't be seen from outside (a text back after a missed call, following up quotes): the owner tells us,
//   and the page says so.

import { SPOTS, summarise, type Rank } from "./heatmap";

/** Saved with every score, so an old score can always be read the way it was made. */
export const SCORE_VERSION = "tgs-1";

/** The exact words under the button, saved with the map check (HeatmapCheck.consentText). */
export const FREE_SCAN_CONSENT = "Ross will call or text you about your results. By pressing the button you agree to that.";
/** The optional box, kept apart from the words above. */
export const MARKETING_CONSENT = "Also text me tips and offers from Rank with Ross. I can reply STOP at any time.";

export const FREE_SCAN_ERRORS = {
  mobile: "Please type an Australian mobile number, like 0400 123 456.",
  gone: "We couldn’t find your check. Please start again.",
  generic: "Something went wrong. Please try again, or text Ross on 0400 369 865.",
};

// ---------- The mobile number ----------

/** An Australian mobile number as +614XXXXXXXX, or null (a landline or anything else). */
export function cleanMobile(raw: unknown): string | null {
  let d = String(raw ?? "").replace(/[\s().-]/g, "");
  if (!/^\+?\d{9,13}$/.test(d)) return null;
  if (d.startsWith("+61")) d = d.slice(3);
  else if (d.startsWith("+")) return null; // another country
  else if (d.startsWith("61") && d.length >= 11) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return /^4\d{8}$/.test(d) ? `+61${d}` : null;
}

/** "+61400123456" as people write it: "0400 123 456". */
export const showMobile = (e164: string) => (/^\+614\d{8}$/.test(e164) ? `0${e164.slice(3, 6)} ${e164.slice(6, 9)} ${e164.slice(9)}` : e164);

// ---------- Reading what Google and the website give us ----------

/** The suburb in a Google address: "Apt 802/237 Adelaide Terrace, East Perth WA 6000" gives "East Perth". */
export function suburbOf(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !/^australia$/i.test(p));
  for (let i = parts.length - 1; i >= 0; i--) {
    const m = /^(.+?)\s+(NSW|VIC|QLD|WA|SA|TAS|NT|ACT)(\s+\d{4})?$/i.exec(parts[i]);
    if (m && /\p{L}/u.test(m[1])) return m[1].trim();
  }
  return null;
}

/** What a home page shows a customer on a phone. Only what the page itself says. */
export interface SiteFacts {
  /** Set up for phone screens (the viewport tag). */
  phoneReady: boolean;
  /** A phone number people can tap to call. */
  tapToCall: boolean;
  /** A form, or a link to a contact, quote or booking page, or an email link. */
  enquiry: boolean;
}

export function readSite(html: string): SiteFacts {
  const page = html.slice(0, 800_000);
  const forms = [...page.matchAll(/<form\b[\s\S]*?<\/form>/gi)].map((m) => m[0]);
  const formAsks = forms.some((f) => /<textarea\b|type=["']?(email|tel)\b/i.test(f));
  const links = [...page.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const askLink = links.some(([, attrs, inner]) => {
    const href = /href=["']([^"']*)["']/i.exec(attrs)?.[1] ?? "";
    if (/^mailto:/i.test(href)) return true;
    if (/^tel:/i.test(href)) return false;
    const words = `${href} ${inner.replace(/<[^>]*>/g, " ")}`;
    return /contact|quote|enquir|inquir|book(ing)?\b|get[\s-]in[\s-]touch|request/i.test(words);
  });
  return {
    phoneReady: /<meta\b[^>]*name=["']viewport["'][^>]*>/i.test(page),
    tapToCall: /href=["']tel:/i.test(page),
    enquiry: formAsks || askLink,
  };
}

// ---------- The parts the checks save (FreeScan's Json columns) ----------

export type Answer = "yes" | "no";
export interface Answers {
  missedCall?: Answer | null;
  quoteFollowUp?: Answer | null;
}

export type ProfilePart = { ok: true; website: string | null; phone: string | null; rating: number | null; reviews: number | null } | { ok: false };

export type WebsitePart =
  /** Google's profile for the business has no website on it. */
  | { state: "none" }
  /** We couldn't open it, or couldn't read the Google profile to find it. */
  | { state: "failed"; url: string | null }
  | ({ state: "ok"; url: string } & SiteFacts);

export type PeersPart =
  /** The reviews of the other businesses Google Maps showed first for the same search, from the middle of their map. */
  | { state: "ok"; keyword: string; counts: number[] }
  | { state: "failed" };

export interface AiAnswer {
  engine: string;
  label: string;
  question: string;
  /** False: the tool didn't answer. */
  answered: boolean;
  /** True: Google showed no AI answer for this search. */
  none: boolean;
  named: boolean;
  /** The businesses it named, first 5. */
  names: string[];
}

export type AiPart = { state: "ok"; keyword: string; place: string; answers: AiAnswer[] } | { state: "failed"; why: string };

/** Everything the score is made from. */
export interface ScanParts {
  business: string;
  /** The search word the map used. */
  keyword: string | null;
  /** Where the map was: the suburb, or "your area". */
  area: string;
  /** The map check's status and its 49 places (HeatmapCheck.points). */
  mapStatus: string;
  ranks: Rank[];
  /** Stars and reviews from Google (the profile, or Google Maps' list when the profile didn't answer). */
  rating: number | null;
  reviews: number | null;
  website: WebsitePart | null;
  peers: PeersPart | null;
  ai: AiPart | null;
  answers: Answers;
}

// ---------- The score ----------

export type PillarKey = "site" | "google" | "reviews" | "ai";

/** One line of a part: what we looked at, what we saw, and what would help. */
export interface Item {
  key: string;
  label: string;
  max: number;
  /** Null: we couldn't check it (not zero). */
  points: number | null;
  have: string;
  /** What would help, when it isn't full marks. */
  fix: string | null;
  /** The owner told us; we can't see it from outside. */
  self?: boolean;
}

export interface Pillar {
  key: PillarKey;
  title: string;
  question: string;
  max: 25;
  /** The points of the lines we could check, exactly (not rounded). */
  points: number;
  complete: boolean;
  items: Item[];
  /** Plain lines on what we checked, so the score can be checked by hand. */
  evidence: string[];
}

export interface Result {
  version: string;
  pillars: Pillar[];
  /** Out of 100, rounded once. Null unless every line was checked. */
  total: number | null;
  complete: boolean;
  /** At least one line we checked lost points: "your bucket may have a few leaks" is true. */
  leaks: boolean;
  /** The line that loses the most points, with what would help. */
  next: { label: string; fix: string } | null;
  /** Everything we can check is checked: only the owner's two answers are missing for a full score. */
  needsAnswers: boolean;
  verdict: string;
}

const MIN_SPOTS = SPOTS - 12; // the map check fails past 12 unanswered spots; the score needs the same
const MIN_PEERS = 5;
const MIN_AI_ANSWERS = 3;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;

export function median(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function pillar(key: PillarKey, title: string, question: string, items: Item[], evidence: string[]): Pillar {
  return {
    key,
    title,
    question,
    max: 25,
    points: items.reduce((a, i) => a + (i.points ?? 0), 0),
    complete: items.every((i) => i.points !== null),
    items,
    evidence,
  };
}

function sitePillar(p: ScanParts): Pillar {
  const w = p.website;
  const unknown = !w || w.state === "failed";
  const none = w?.state === "none";
  const ok = w?.state === "ok" ? w : null;
  const seen = (yes: boolean | undefined) => (unknown ? null : yes ? 5 : 0);
  const items: Item[] = [
    {
      key: "phone-ready",
      label: "Website works on a phone",
      max: 5,
      points: seen(ok?.phoneReady),
      have: unknown ? "We couldn’t open your website" : none ? "No website on your Google profile" : ok!.phoneReady ? "Yes" : "Not set up for phone screens",
      fix: none
        ? "Put your website on your Google profile. No website yet? A simple one that works on a phone is the place to start."
        : ok && !ok.phoneReady
          ? "Most people find a tradie on their phone. Make your website fit a phone screen."
          : null,
    },
    {
      key: "tap-to-call",
      label: "Tap to call",
      max: 5,
      points: seen(ok?.tapToCall),
      have: unknown ? "Not checked" : none ? "No website to check" : ok!.tapToCall ? "Yes" : "No",
      fix: ok && !ok.tapToCall ? "Make your phone number a link, so people on a phone can tap it to call you." : null,
    },
    {
      key: "enquiry",
      label: "Easy way to ask for a quote",
      max: 5,
      points: seen(ok?.enquiry),
      have: unknown ? "Not checked" : none ? "No website to check" : ok!.enquiry ? "Yes" : "No form or quote link on the home page",
      fix: ok && !ok.enquiry ? "Add a short quote form to your home page, so people who can’t call can still ask." : null,
    },
    {
      key: "missed-call",
      label: "Text back after a missed call",
      max: 5,
      points: p.answers.missedCall ? (p.answers.missedCall === "yes" ? 5 : 0) : null,
      have: p.answers.missedCall === "yes" ? "Yes, you said" : p.answers.missedCall === "no" ? "No, you said" : "Not answered",
      fix: p.answers.missedCall === "no" ? "Send a text straight back when you miss a call, so the caller doesn’t just ring the next tradie." : null,
      self: true,
    },
    {
      key: "quote-follow-up",
      label: "Quotes followed up",
      max: 5,
      points: p.answers.quoteFollowUp ? (p.answers.quoteFollowUp === "yes" ? 5 : 0) : null,
      have: p.answers.quoteFollowUp === "yes" ? "Always, you said" : p.answers.quoteFollowUp === "no" ? "Not always, you said" : "Not answered",
      fix: p.answers.quoteFollowUp === "no" ? "Follow up every quote a few days after you send it. A short text is enough." : null,
      self: true,
    },
  ];
  const evidence = ok ? [`We opened ${ok.url.replace(/^https?:\/\//, "").replace(/\/$/, "")} as a phone would.`] : none ? ["Your Google profile has no website on it."] : [];
  if (p.answers.missedCall || p.answers.quoteFollowUp) evidence.push("Two lines are your own answers. We can’t see those from outside.");
  return pillar("site", "Website and follow-up", "Can customers reach you, and do they hear back?", items, evidence);
}

function googlePillar(p: ScanParts): Pillar {
  const s = summarise(p.ranks);
  const usable = p.mapStatus === "done" && s.checked >= MIN_SPOTS;
  const top10 = s.top3 + s.mid;
  const items: Item[] = [
    {
      key: "top-10",
      label: "Top 10 on Google Maps",
      max: 25,
      points: usable ? (25 * top10) / s.checked : null,
      have: usable ? `${top10} of ${s.checked} spots` : p.mapStatus === "capped" ? "Not checked today" : "We couldn’t finish your map",
      fix: usable && top10 < s.checked ? "Show up in more of your area: a full Google profile, real job photos, steady reviews and posts each week all help." : null,
    },
  ];
  const evidence = usable
    ? [
        `We searched Google Maps for “${p.keyword}” from ${SPOTS} spots, 2 km apart, across a 12 km square around ${p.area}.`,
        `Top 3 in ${s.top3} spots, 4 to 10 in ${s.mid}, 11 to 20 in ${s.low}, not in the top 20 in ${s.out}.${s.failed ? ` ${plural(s.failed, "spot")} didn’t answer and don’t count.` : ""}`,
      ]
    : [];
  return pillar("google", "Google Maps", "Do you show up when locals search?", items, evidence);
}

function reviewsPillar(p: ScanParts): Pillar {
  const n = p.reviews;
  const zero = n === 0;
  const peers = p.peers?.state === "ok" && p.peers.counts.length >= MIN_PEERS ? p.peers : null;
  const mid = peers ? median(peers.counts) : null;
  const items: Item[] = [
    {
      key: "rating",
      label: "Star rating",
      max: 10,
      points: zero ? 0 : n !== null && p.rating !== null ? (10 * Math.min(5, Math.max(0, p.rating))) / 5 : null,
      have: zero ? "No Google reviews yet" : p.rating !== null && n !== null ? `${p.rating.toFixed(1)} stars` : "Not checked",
      fix: zero ? "Ask your happy customers for a Google review after each job." : p.rating !== null && p.rating < 4.5 ? "Reply to every review, and keep asking happy customers for one after each job." : null,
    },
    {
      key: "count",
      label: "Number of reviews",
      max: 15,
      points: zero ? 0 : n === null || mid === null ? null : mid === 0 ? 15 : (15 * Math.min(1, n / mid)),
      have: n === null ? "Not checked" : zero ? "None yet" : mid === null ? plural(n, "review") : `${plural(n, "review")}. Nearby: ${plural(Math.round(mid), "review")}`,
      fix:
        (zero || (n !== null && mid !== null && n < mid))
          ? "Ask every happy customer for a review after each job. A steady trickle looks better than a burst."
          : null,
    },
  ];
  const evidence: string[] = [];
  if (n !== null) evidence.push(zero ? "Google shows no reviews for your business yet." : `Google shows ${plural(n, "review")}${p.rating !== null ? ` at ${p.rating.toFixed(1)} stars` : ""}.`);
  if (peers && mid !== null) evidence.push(`The ${peers.counts.length} other businesses Google Maps shows first for “${peers.keyword}” in the middle of your area have ${plural(Math.round(mid), "review")} (the middle one).`);
  else if (!zero) evidence.push("We couldn’t find enough nearby businesses to compare your number of reviews with.");
  return pillar("reviews", "Reviews", "Do people trust you at a glance?", items, evidence);
}

function aiPillar(p: ScanParts): Pillar {
  const ai = p.ai?.state === "ok" ? p.ai : null;
  const valid = ai ? ai.answers.filter((a) => a.answered && !a.none) : [];
  const named = valid.filter((a) => a.named).length;
  const usable = valid.length >= MIN_AI_ANSWERS;
  const items: Item[] = [
    {
      key: "named",
      label: "Named in AI answers",
      max: 25,
      points: usable ? (25 * named) / valid.length : null,
      have: usable ? `${named} of ${plural(valid.length, "answer")}` : "We couldn’t get enough answers",
      fix: usable && named < valid.length ? "AI tools repeat what the web says about you. Keep your Google profile, website and listings full and the same everywhere." : null,
    },
  ];
  const evidence = ai
    ? [
        `We asked ${[...new Set(ai.answers.map((a) => a.label))].join(", ")}: ${[...new Set(ai.answers.map((a) => `“${a.question}”`))].join(" and ")}.`,
        ...ai.answers.map((a) =>
          !a.answered
            ? `${a.label}, “${a.question}”: didn’t answer, so it doesn’t count.`
            : a.none
              ? `${a.label}, “${a.question}”: Google showed no AI answer, so it doesn’t count.`
              : `${a.label}, “${a.question}”: ${a.named ? "named you" : a.names.length ? `named ${a.names.slice(0, 3).join(", ")}${a.names.length > 3 ? " and others" : ""}` : "named no business"}.`,
        ),
        "AI answers change from day to day. This is what they said today.",
      ]
    : [];
  return pillar("ai", "AI answers", "Do ChatGPT and Google’s AI name you?", items, evidence);
}

export function scoreScan(p: ScanParts): Result {
  const pillars = [sitePillar(p), googlePillar(p), reviewsPillar(p), aiPillar(p)];
  const complete = pillars.every((x) => x.complete);
  const exact = pillars.reduce((a, x) => a + x.points, 0);
  const total = complete ? Math.round(exact) : null;
  const lost = pillars
    .flatMap((x) => x.items)
    .filter((i) => i.points !== null && i.points < i.max - 0.001 && i.fix)
    .sort((a, b) => b.max - (b.points ?? 0) - (a.max - (a.points ?? 0)));
  const leaks = lost.length > 0;
  const unknown = pillars.flatMap((x) => x.items).filter((i) => i.points === null);
  const needsAnswers = unknown.length > 0 && unknown.every((i) => i.self);
  return {
    version: SCORE_VERSION,
    pillars,
    total,
    complete,
    leaks,
    next: lost[0] ? { label: lost[0].label, fix: lost[0].fix! } : null,
    needsAnswers,
    verdict: verdictFor(total, leaks, needsAnswers),
  };
}

/** The line under the score. Praise is only for a strong score; "leaks" only when a line we checked lost points. */
export function verdictFor(total: number | null, leaks: boolean, needsAnswers = false): string {
  if (total === null && needsAnswers) return "Answer the two quick questions below to see your full score.";
  if (total === null) return "We couldn’t finish every check, so there’s no full score yet. Here’s what we found.";
  if (total >= 80) return leaks ? "That’s a strong result. Nice work. There are still a few small gaps below." : "That’s a strong result. Nice work.";
  if (total >= 55) return leaks ? "A good base. Your bucket may have a few leaks, and they’re below." : "A good base.";
  return leaks ? "Your bucket may have a few leaks. Here’s where work could be slipping through." : "Here’s what we found.";
}

// ---------- What the page sees ----------

export type Step = "waiting" | "checking" | "done" | "unavailable";

export interface PublicScan {
  /** waiting: no business picked yet | running | done | capped: today's limit, Ross sends it */
  status: "waiting" | "running" | "done" | "capped";
  firstName: string;
  business: { name: string; address: string | null; category: string | null; rating: number | null; reviews: number | null } | null;
  keyword: string | null;
  area: string;
  progress: { site: Step; google: Step; reviews: Step; ai: Step; spotsDone: number; spots: number };
  /** The 49 Google Maps places so far (1 to 20, 0 not in the top 20, -1 couldn't check, null not yet). */
  ranks: Rank[];
  answers: Answers;
  result: Result | null;
  /** The map check's id: the booking calendar carries it, and the full map opens at /visibility?r=<id>. */
  mapId: string;
  booked: boolean;
  checkedAt: string | null;
}

export interface ScanRow {
  answers: unknown;
  profile: unknown;
  website: unknown;
  peers: unknown;
  ai: unknown;
  startedAt: Date | null;
  finishedAt: Date | null;
  bookedAt: Date | null;
}

export interface MapRow {
  id: string;
  firstName: string;
  status: string;
  keyword: string;
  business: string | null;
  address: string | null;
  suburb: string | null;
  category: string | null;
  rating: number | null;
  reviews: number | null;
  points: unknown;
  done: number;
}

const asObj = <T>(v: unknown): T | null => (v && typeof v === "object" ? (v as T) : null);

/** The parts of a scan, ready to score. */
export function partsOf(scan: ScanRow, map: MapRow): ScanParts {
  const profile = asObj<ProfilePart>(scan.profile);
  const fromProfile = profile?.ok ? profile : null;
  const saved = Array.isArray(map.points) ? (map.points as unknown[]) : [];
  return {
    business: map.business ?? "",
    keyword: map.keyword || null,
    area: suburbOf(map.address) ?? map.suburb ?? "your area",
    mapStatus: map.status,
    ranks: Array.from({ length: SPOTS }, (_, i) => (typeof saved[i] === "number" ? (saved[i] as number) : null)),
    rating: fromProfile && fromProfile.rating !== null ? fromProfile.rating : map.rating,
    reviews: fromProfile && fromProfile.reviews !== null ? fromProfile.reviews : map.reviews,
    website: asObj<WebsitePart>(scan.website),
    peers: asObj<PeersPart>(scan.peers),
    ai: asObj<AiPart>(scan.ai),
    answers: asObj<Answers>(scan.answers) ?? {},
  };
}

const MAP_DONE = ["done", "failed"];

/** What the person sees: their first name (they typed it), their business's public Google details, progress and score. */
export function publicScan(scan: ScanRow, map: MapRow): PublicScan {
  const parts = partsOf(scan, map);
  const picked = Boolean(map.business) && !["finding", "nomatch", "pick"].includes(map.status);
  const status: PublicScan["status"] = !picked ? "waiting" : map.status === "capped" ? "capped" : scan.finishedAt && MAP_DONE.includes(map.status) ? "done" : "running";
  const part = (have: unknown, failed: boolean): Step => (have ? (failed ? "unavailable" : "done") : scan.startedAt ? "checking" : "waiting");
  const google: Step = map.status === "done" ? "done" : map.status === "failed" ? "unavailable" : map.status === "running" ? "checking" : "waiting";
  return {
    status,
    firstName: map.firstName,
    business: map.business ? { name: map.business, address: map.address, category: map.category, rating: parts.rating, reviews: parts.reviews } : null,
    keyword: parts.keyword,
    area: parts.area,
    progress: {
      site: part(scan.website, parts.website?.state === "failed"),
      google,
      reviews: part(scan.peers, parts.peers?.state !== "ok" && parts.reviews !== 0),
      ai: part(scan.ai, parts.ai?.state !== "ok"),
      spotsDone: map.done,
      spots: SPOTS,
    },
    ranks: parts.ranks,
    answers: { missedCall: parts.answers.missedCall ?? null, quoteFollowUp: parts.answers.quoteFollowUp ?? null },
    result: status === "done" ? scoreScan(parts) : null,
    mapId: map.id,
    booked: Boolean(scan.bookedAt),
    checkedAt: scan.finishedAt ? scan.finishedAt.toISOString() : null,
  };
}

/** Ross's one line per part, for his email: "Google Maps 14/25", or "Google Maps: not complete". */
export function pillarLine(p: Pillar): string {
  return p.complete ? `${p.title}: ${Math.round(p.points)}/25` : `${p.title}: not complete (${p.items.filter((i) => i.points === null).map((i) => i.label.toLowerCase()).join(", ")} unknown)`;
}

/** Google Maps' answer for one business by its id (Litescrape): its website, phone, stars and reviews. */
export function parseProfileFacts(raw: unknown): ProfilePart {
  const p = (raw as { place_results?: Record<string, unknown> } | null)?.place_results;
  if (!p || typeof p !== "object") return { ok: false };
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const website = str(p.website);
  return {
    ok: true,
    // Google's own redirect links aren't the business's website.
    website: website && !/^https?:\/\/(www\.)?google\./i.test(website) ? website : null,
    phone: str(p.phone),
    rating: num(p.rating),
    // No review count and no stars on a profile Google did give us: it has no reviews yet (a real 0, not unknown).
    reviews: num(p.reviews) !== null ? Math.max(0, Math.round(num(p.reviews)!)) : num(p.rating) === null ? 0 : null,
  };
}
