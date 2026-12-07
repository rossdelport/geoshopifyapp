// Ross's Chrome extension (7 Dec 2026), server side: reading Google profiles, the profile score, the reviews gap
// (app/lib/extension.ts), one business against the top 3 and the 49-spot map (app/lib/extension.server.ts), and the
// password on rankwithross.com.au/api/ext. Treg, Claude and the database are stand-ins: no network, no database.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs } from "react-router";

const h = vi.hoisted(() => {
  process.env.GEO_ADMIN_PASSWORD = "letmein";
  process.env.CHECK_IP_SECRET = "test-secret";
  return {
    calls: [] as { endpoint: string; body: unknown }[],
    profiles: {} as Record<string, unknown>,
    list: null as unknown,
    rows: [] as Record<string, unknown>[],
    queued: [] as { type: string; payload: unknown }[],
  };
});

vi.mock("../app/db.server", () => ({
  default: {
    heatmapCheck: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { ...data, id: `ext${h.rows.length + 1}0000`, createdAt: new Date(), updatedAt: new Date() };
        h.rows.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(h.rows.find((r) => r.id === where.id)!, data)),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.rows.find((r) => r.id === where.id) ?? null),
    },
  },
}));
vi.mock("../app/lib/jobs.server", () => ({
  MAX_ATTEMPTS: 4,
  registerJob: () => {},
  enqueue: vi.fn(async (type: string, payload: unknown) => h.queued.push({ type, payload })),
}));
vi.mock("../app/lib/ai.server", () => ({ aiConfigured: () => false, askJson: vi.fn() }));
vi.mock("../app/lib/email.server", () => ({ emailConfigured: () => true, sendEmail: vi.fn() }));
vi.mock("../app/lib/treg.server", () => ({
  tregCall: vi.fn(async (endpoint: string, opts: { body?: unknown }) => {
    h.calls.push({ endpoint, body: opts.body });
    if (endpoint === "serper.google.serp.places") return { places: [] };
    if (endpoint === "dataforseo.x.business-data-google-my-business-info-live") {
      const cid = String((opts.body as { keyword: string }[])[0].keyword).slice(4);
      const item = h.profiles[cid];
      if (item instanceof Error) throw item;
      return { tasks: [{ status_code: 20000, result: [{ items: item ? [item] : [] }] }] };
    }
    if (endpoint === "dataforseo.x.serp-google-maps-live-advanced") return h.list;
    throw new Error(`unexpected ${endpoint}`);
  }),
}));

import { EXTENSION_SOURCE, benchmarkOf, cleanCid, cleanSpot, parseMapList, parseProfile, reviewsGap, scoreProfile, type Profile } from "../app/lib/extension";
import { checkForExtension, startMapForExtension } from "../app/lib/extension.server";
import { action } from "../app/routes/api.ext";
import { sendNotice } from "../app/lib/heatmap.server";
import { sendEmail } from "../app/lib/email.server";

const hours = { work_hours: { timetable: { monday: [{ open: { hour: 7, minute: 0 }, close: { hour: 17, minute: 0 } }], sunday: null } } };

/** A Google profile as DataForSEO's business info gives it. */
function info(cid: string, o: Record<string, unknown> = {}) {
  return {
    type: "google_business_info",
    title: `Business ${cid}`,
    cid,
    place_id: `place${cid}`,
    category: "Plumber",
    additional_categories: ["Gasfitter", "Drainage service", "Service establishment", "Hot water system supplier"],
    address: "1 High St, Earlwood NSW 2206",
    phone: "+61400000000",
    url: "https://www.example.com.au/?utm_source=google",
    description: "x".repeat(300),
    services: Array.from({ length: 12 }, (_, i) => ({ title: `Job ${i}` })),
    total_photos: 60,
    is_claimed: true,
    rating: { value: 4.9, votes_count: 200 },
    work_time: hours,
    latitude: -33.95,
    longitude: 151.12,
    ...o,
  };
}
/** One row of a Google Maps list (DataForSEO maps). */
const row = (cid: string, reviews: number, o: Record<string, unknown> = {}) => ({
  type: "maps_search",
  title: `Business ${cid}`,
  cid,
  place_id: `place${cid}`,
  category: "Plumber",
  additional_categories: null,
  total_photos: 9,
  is_claimed: true,
  rating: { value: 4.8, votes_count: reviews },
  url: "https://rival.com.au/",
  phone: "+61411111111",
  work_hours: hours,
  ...o,
});
const mapsAnswer = (items: unknown[]) => ({ tasks: [{ status_code: 20000, result: [{ items }] }] });

beforeEach(() => {
  h.calls = [];
  h.profiles = {};
  h.list = null;
  h.rows = [];
  h.queued = [];
});

describe("reading Google profiles", () => {
  it("reads a whole profile, leaving out Google's own 'Service establishment' label and tracking tags", () => {
    const p = parseProfile({ tasks: [{ result: [{ items: [info("5645349958692958002")] }] }] })!;
    expect(p).toMatchObject({
      cid: "5645349958692958002",
      name: "Business 5645349958692958002",
      extraCategories: ["Gasfitter", "Drainage service", "Hot water system supplier"],
      website: "example.com.au",
      services: 12,
      photos: 60,
      claimed: true,
      rating: 4.9,
      reviews: 200,
      hours: true,
      full: true,
    });
    expect(parseProfile({ tasks: [{ result: [{ items: [] }] }] })).toBeNull();
    expect(parseProfile(null)).toBeNull();
  });

  it("reads a Google Maps list in order, without the about words or services, and says when the search failed", () => {
    const list = parseMapList(mapsAnswer([row("11", 16), { type: "maps_paid_item", title: "Ad" }, row("22", 30, { address: null, url: "https://www.google.com/goto?url=x" })]));
    expect(list.map((p) => p.cid)).toEqual(["11", "22"]);
    expect(list[1]).toMatchObject({ full: false, description: null, services: 0, website: null, address: null, hours: true });
    expect(() => parseMapList({ tasks: [{ status_code: 40501, status_message: "Invalid" }] })).toThrow(/Invalid/);
  });

  it("only takes a Google id made of digits, and a real spot", () => {
    expect(cleanCid("5645349958692958002")).toBe("5645349958692958002");
    expect(cleanCid("0x4e58:1")).toBeNull();
    expect(cleanCid("")).toBeNull();
    expect(cleanSpot("-33.9", 151.2)).toEqual({ lat: -33.9, lng: 151.2 });
    expect(cleanSpot(0, 0)).toBeNull();
    expect(cleanSpot(-95, 151)).toBeNull();
    expect(cleanSpot("x", 1)).toBeNull();
  });
});

describe("the profile score", () => {
  const full = parseProfile({ tasks: [{ result: [{ items: [info("1")] }] }] })!;
  const bench = { avgReviews: 200, mostPhotos: 60, mostCategories: 3 };

  it("adds up to exactly 100 for a profile with everything", () => {
    const s = scoreProfile(full, bench);
    expect(s.checks.reduce((a, c) => a + c.max, 0)).toBe(100);
    expect(s.score).toBe(100);
    expect(s.checks.every((c) => c.tip === null)).toBe(true);
  });

  it("says what's missing in plain words", () => {
    const thin: Profile = { ...full, claimed: false, website: null, phone: null, hours: false, description: null, services: 0, photos: 3, extraCategories: [], rating: 4.1, reviews: 20 };
    const s = scoreProfile(thin, { avgReviews: 340, mostPhotos: 128, mostCategories: 7 });
    expect(s.score).toBe(Math.round((23 * 20) / 340) + 4); // a few reviews' worth, plus 4 for the stars
    const tips = Object.fromEntries(s.checks.map((c) => [c.key, c.tip]));
    expect(tips.reviews).toBe("Get more reviews from real customers. The top 3 here have 340 reviews on average.");
    expect(tips.photos).toBe("Add photos of real jobs. Aim for 50 or more. One of the top 3 has 128 photos.");
    expect(tips.categories).toBe("Add extra categories for the other jobs you do. One of the top 3 has 7.");
    expect(tips.claimed).toMatch(/Nobody has claimed/);
    for (const c of s.checks) expect(c.tip ?? "").not.toMatch(/—|top 3 spot|guarantee/i);
  });

  it("counts what it couldn't read as unknown, not as missing", () => {
    const [p] = parseMapList(mapsAnswer([row("9", 50, { total_photos: null, is_claimed: null })]));
    const s = scoreProfile(p, bench);
    const unknown = s.checks.filter((c) => c.unknown).map((c) => c.key);
    expect(unknown.sort()).toEqual(["claimed", "description", "photos", "services"]);
    expect(s.checks.filter((c) => c.unknown).every((c) => c.tip === null && c.have === "?")).toBe(true);
  });

  it("measures reviews against the top 3 near the business", () => {
    const rivals = parseMapList(mapsAnswer([row("1", 100), row("2", 200), row("3", 300, { total_photos: 400, additional_categories: ["A", "B"] })]));
    expect(benchmarkOf(rivals)).toEqual({ avgReviews: 200, mostPhotos: 400, mostCategories: 2 });
    expect(benchmarkOf([])).toEqual({ avgReviews: null, mostPhotos: null, mostCategories: null });
  });
});

describe("the reviews gap", () => {
  const [first, second] = parseMapList(mapsAnswer([row("1", 614, { title: "Bayside Plumbing" }), row("2", 12)]));
  it("says how many more reviews to match number 1", () => {
    expect(reviewsGap(second, first)).toEqual({ more: 602, line: "You need 602 more reviews to match Bayside Plumbing, number 1 here." });
    expect(reviewsGap({ ...second, reviews: 613 }, first)!.line).toBe("You need 1 more review to match Bayside Plumbing, number 1 here.");
    expect(reviewsGap({ ...second, reviews: 700 }, first)).toEqual({ more: 0, line: "You already have more reviews than Bayside Plumbing, number 1 here." });
    expect(reviewsGap(first, first)).toEqual({ more: 0, line: "Google shows you number 1 here." });
    expect(reviewsGap(second, null)).toBeNull();
  });
});

describe("one business against the top 3", () => {
  it("reads the business, searches Google Maps from it and scores it against the first 3 others", async () => {
    h.profiles = { "500": info("500", { rating: { value: 4.6, votes_count: 12 }, total_photos: 4, additional_categories: null }), "1": info("1"), "3": info("3") };
    h.list = mapsAnswer([row("1", 614), row("500", 12), row("2", 90), row("3", 300), row("4", 10)]);
    const out = await checkForExtension({ cid: "500", name: "Business 500", lat: -33.95, lng: 151.12, keyword: "Plumber", timeZone: "Australia/Sydney" }, new Date("2026-12-07T05:00:00Z"));
    if (!out.ok) throw new Error(out.error);
    expect(out.keyword).toBe("plumber");
    expect(out.from).toEqual({ lat: -33.95, lng: 151.12, suburb: null });
    expect(out.you).toMatchObject({ cid: "500", reviews: 12, place: 2, full: true });
    expect(out.rivals.map((r) => [r.cid, r.place, r.full])).toEqual([
      ["1", 1, true],
      ["2", 3, false], // its whole profile didn't come back: Google Maps' row is used
      ["3", 4, true],
    ]);
    expect(out.gap!.more).toBe(602);
    expect(out.you.score).toBeLessThan(out.rivals[0].score);
    expect(out.rough).toBe(false);
    const maps = h.calls.find((c) => c.endpoint === "dataforseo.x.serp-google-maps-live-advanced")!;
    expect(maps.body).toEqual([{ keyword: "plumber", location_coordinate: "-33.950000,151.120000,13z", language_code: "en", depth: 20 }]);
    // Paid look-ups: the business, Google Maps once, and the top 3 (no 4th).
    expect(h.calls.filter((c) => c.endpoint.includes("business-info")).length).toBe(4);
  });

  it("picks a search word from Google's category when Ross typed none, and flags a hidden address", async () => {
    h.profiles = { "500": info("500", { address: null, category: "House cleaning service" }) };
    h.list = mapsAnswer([row("1", 5)]);
    const out = await checkForExtension({ cid: "500", lat: -31.95, lng: 115.86 });
    if (!out.ok) throw new Error(out.error);
    expect(out.keyword).toBe("house cleaning");
    expect(out.rough).toBe(true);
    expect(out.rivals).toHaveLength(1);
  });

  it("says so when Google has no such business or doesn't answer", async () => {
    expect(await checkForExtension({ cid: "not a cid" })).toMatchObject({ ok: false, status: 422 });
    h.list = mapsAnswer([]);
    expect(await checkForExtension({ cid: "777", keyword: "plumber" })).toMatchObject({ ok: false });
    h.profiles = { "777": info("777") };
    h.list = { tasks: [{ status_code: 50000, status_message: "down" }] };
    expect(await checkForExtension({ cid: "777", keyword: "plumber", lat: -33, lng: 151 })).toMatchObject({ ok: false, status: 502 });
  });
});

describe("the 49-spot map from the extension", () => {
  it("queues the map check's own job, tagged so it isn't a lead and Ross isn't emailed", async () => {
    const out = await startMapForExtension({ cid: "500", name: "Smith Plumbing", keyword: "plumber", lat: -33.95, lng: 151.12, reviews: 12, rating: 4.6 });
    if (!out.ok) throw new Error(out.error);
    expect(h.rows[0]).toMatchObject({ utmSource: EXTENSION_SOURCE, cid: "500", keyword: "plumber", lat: -33.95, lng: 151.12, status: "queued", phone: "extension" });
    expect(h.queued).toEqual([{ type: "heatmap.run", payload: { id: out.id } }]);
    await sendNotice(out.id);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(await startMapForExtension({ cid: "500", name: "Smith Plumbing", keyword: "", lat: 1, lng: 1 })).toMatchObject({ ok: false });
  });
});

describe("rankwithross.com.au/api/ext", () => {
  const call = (body: unknown, key?: string, ip = "203.0.113.9") =>
    action({
      request: new Request("https://rankwithross.com.au/api/ext", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(key ? { "x-rwr-key": key } : {}) },
        body: JSON.stringify(body),
      }),
    } as ActionFunctionArgs);

  it("only answers with Ross's admin password, and stops guessing after 5 wrong tries", async () => {
    expect((await call({ intent: "hello" })).status).toBe(401);
    const ok = await call({ intent: "hello" }, "letmein");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expect(ok.headers.get("access-control-allow-origin")).toBeNull();
    for (let i = 0; i < 5; i++) expect((await call({ intent: "hello" }, "guess", "198.51.100.7")).status).toBe(401);
    const locked = await call({ intent: "hello" }, "letmein", "198.51.100.7");
    expect(locked.status).toBe(401);
    expect((await locked.json()).error).toMatch(/Too many wrong tries/);
  });

  it("turns away anything it doesn't know", async () => {
    expect((await call({ intent: "nope" }, "letmein")).status).toBe(400);
    expect((await call({ intent: "find", q: "ab" }, "letmein")).status).toBe(422);
  });
});
