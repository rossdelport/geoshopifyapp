// Version 2 of Ross's Chrome extension (7 Dec 2026): recent reviews, replies and posts; distance and why the top 3 are
// there; weak profiles; the website check; the AI check; listing sites; saved leads; map pictures
// (app/lib/extension-tools.ts and .server.ts, routes/api.ext-tile.$z.$x.$y.tsx). Treg, Claude, websites and the
// database are stand-ins: no network, no database.

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.GEO_ADMIN_PASSWORD = "letmein";
  process.env.CHECK_IP_SECRET = "test-secret";
  return {
    calls: [] as { endpoint: string; body?: unknown; query?: unknown }[],
    answers: {} as Record<string, unknown>,
    pages: {} as Record<string, { status: number; text: string }>,
    leads: [] as Record<string, unknown>[],
    ai: null as unknown,
  };
});

vi.mock("../app/db.server", () => ({
  default: {
    extLead: {
      findUnique: vi.fn(async ({ where }: { where: { cid: string } }) => h.leads.find((r) => r.cid === where.cid) ?? null),
      upsert: vi.fn(async ({ where, create, update }: { where: { cid: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        const have = h.leads.find((r) => r.cid === where.cid);
        if (have) return Object.assign(have, update);
        const row = { id: `lead${h.leads.length + 1}`, ...create };
        h.leads.push(row);
        return row;
      }),
    },
  },
}));
vi.mock("../app/lib/jobs.server", () => ({ MAX_ATTEMPTS: 4, registerJob: () => {}, enqueue: vi.fn() }));
vi.mock("../app/lib/email.server", () => ({ emailConfigured: () => true, sendEmail: vi.fn() }));
vi.mock("../app/lib/ai.server", () => ({
  aiConfigured: () => h.ai !== null,
  askJson: vi.fn(async (o: { label: string }) => {
    if (o.label === "extension-ai-names") return h.ai;
    throw new Error("no AI here");
  }),
}));
vi.mock("../app/lib/treg.server", () => ({
  tregCall: vi.fn(async (endpoint: string, opts: { body?: unknown; query?: unknown }) => {
    h.calls.push({ endpoint, body: opts.body, query: opts.query });
    const a = h.answers[endpoint];
    if (a instanceof Error || a === undefined) throw a ?? new Error(`unexpected ${endpoint}`);
    return typeof a === "function" ? a(opts) : a;
  }),
  askEngine: vi.fn(async (engine: string) => {
    const a = h.answers[`ask:${engine}`];
    if (a instanceof Error || a === undefined) throw a ?? new Error("no answer");
    return a;
  }),
}));
vi.mock("../app/lib/check.server", () => ({
  safeFetch: vi.fn(async (url: string) => {
    const p = h.pages[url];
    if (!p) throw new Error("can't read");
    return { ...p, url };
  }),
}));
vi.mock("../app/lib/robots.server", () => ({
  robotsFetch: vi.fn(async (url: string) => {
    const p = h.pages[url];
    return p ? { ...p, url } : { status: 404, url, text: "" };
  }),
}));

import { activityChecks, aiSites, cleanTile, distanceKm, emptyActivity, isNamed, listingsFound, nameHasSearch, parseLighthouse, phoneAtTop, phoneDigits, postActivity, readSchema, reviewActivity, sameName, samePhone, siteItems, weakFlags, whyChips } from "../app/lib/extension-tools";
import { activityFor } from "../app/lib/extension.server";
import { aiForExtension, areaForExtension, cleanWebsite, listingsForExtension, saveLeadForExtension, siteForExtension } from "../app/lib/extension-tools.server";
import { loader as tileLoader } from "../app/routes/api.ext-tile.$z.$x.$y";
import type { Profile } from "../app/lib/extension";

const NOW = new Date("2026-12-07T06:00:00Z");
const daysBefore = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const profile = (over: Partial<Profile> = {}): Profile => ({
  cid: "111",
  placeId: "p111",
  featureId: "0x1:0x6f",
  name: "Bayside Plumbing",
  category: "Plumber",
  extraCategories: ["Gasfitter"],
  address: "1 Main St, Earlwood NSW 2206",
  phone: "(02) 9000 1111",
  website: "baysideplumbing.com.au",
  description: null,
  services: 0,
  photos: 40,
  claimed: true,
  rating: 4.8,
  reviews: 120,
  hours: true,
  bookingLink: false,
  lat: -33.92,
  lng: 151.13,
  full: false,
  ...over,
});

beforeEach(() => {
  h.calls.length = 0;
  h.answers = {};
  h.pages = {};
  h.leads.length = 0;
  h.ai = null;
});

describe("recent reviews, replies and Google posts", () => {
  const reviews = {
    search_metadata: { status: "Success" },
    reviews: [
      { iso_date: daysBefore(3), response: { snippet: "Thanks!" } },
      { iso_date: daysBefore(12) },
      { iso_date: daysBefore(29), response: { snippet: "Thanks" } },
      { iso_date: daysBefore(45) },
    ],
  };

  it("counts reviews in the last 30 days and replies to the newest ones", () => {
    expect(reviewActivity(reviews, NOW)).toEqual({ reviews30: 3, more: false, replied: 2, sampled: 4, lastReviewAt: daysBefore(3) });
  });

  it("says 'more' when every review read is from the last 30 days", () => {
    const busy = { reviews: Array.from({ length: 100 }, (_, i) => ({ iso_date: daysBefore(i / 10) })) };
    expect(reviewActivity(busy, NOW)).toMatchObject({ reviews30: 100, more: true });
  });

  it("reads a profile with no reviews or posts as none, and no answer as unknown", () => {
    expect(reviewActivity({ search_metadata: { status: "Success" } }, NOW)).toMatchObject({ reviews30: 0, replied: 0, lastReviewAt: null });
    expect(reviewActivity(null, NOW)).toBeNull();
    expect(postActivity({ search_metadata: { status: "Success" } }, NOW)).toEqual({ lastPostAt: null, posts90: 0 });
    expect(postActivity({ posts: [{ posted_at: daysBefore(15) }, { posted_at: daysBefore(100) }] }, NOW)).toEqual({ lastPostAt: daysBefore(15), posts90: 1 });
  });

  it("gives tips worth no points, so the score stays the same", () => {
    const quiet = { ...emptyActivity(), reviews30: 1, replied: 2, sampled: 20, lastPostAt: daysBefore(60), posts90: 1 };
    const tips = activityChecks(quiet, NOW);
    expect(tips.map((t) => [t.label, t.have])).toEqual([
      ["New reviews", "1 in 30 days"],
      ["Replies to reviews", "2 of the last 20"],
      ["Google posts", "Last one 60 days ago"],
    ]);
    expect(tips.every((t) => t.max === 0 && t.points === 0 && t.tip)).toBe(true);
    const busy = activityChecks({ ...emptyActivity(), reviews30: 9, replied: 20, sampled: 20, lastPostAt: daysBefore(3), posts90: 6 }, NOW);
    expect(busy.every((t) => t.tip === null)).toBe(true);
    expect(activityChecks(emptyActivity(), NOW)).toEqual([]);
  });

  it("reads reviews by Google Maps' id and posts too, and never fails the check when Google doesn't answer", async () => {
    h.answers["litescrape.google.maps.reviews"] = reviews;
    h.answers["litescrape.google.maps.posts"] = new Error("down");
    const a = await activityFor({ featureId: "0x1:0x6f", placeId: "p1" }, NOW);
    expect(a).toMatchObject({ reviews30: 3, replied: 2, lastPostAt: null, posts90: null });
    expect(h.calls.find((c) => c.endpoint === "litescrape.google.maps.reviews")?.query).toMatchObject({ data_id: "0x1:0x6f", sort_by: "newestFirst", num: 100, gl: "au" });
    expect(await activityFor({ featureId: null, placeId: null }, NOW)).toEqual(emptyActivity());
  });
});

describe("distance, why the top 3 are there, and weak profiles", () => {
  it("measures kilometres between two spots", () => {
    expect(distanceKm({ lat: -33.92, lng: 151.13 }, { lat: -33.92, lng: 151.13 })).toBe(0);
    expect(distanceKm({ lat: -33.8688, lng: 151.2093 }, { lat: -33.9173, lng: 151.1035 })).toBeCloseTo(11.1, 0);
  });

  it("knows when the search word is in the business name", () => {
    expect(nameHasSearch("Dial Up Plumbing Sydney", "plumber")).toBe(true);
    expect(nameHasSearch("Bayside Electrical", "emergency plumber")).toBe(false);
  });

  it("gives plain facts as reasons", () => {
    expect(whyChips({ ...profile(), km: 0.4 }, "plumber")).toEqual(["Under 1 km away", "120 reviews", "4.8 stars", "“plumber” in the name", "Plumber"]);
    expect(whyChips({ ...profile({ address: null, name: "Fast Fix", reviews: 1, rating: 5 }), km: 2 }, "plumber")[0]).toBe("Address hidden");
  });

  it("flags weak profiles", () => {
    expect(weakFlags(profile())).toEqual([]);
    expect(weakFlags(profile({ reviews: 4, rating: 3.9, website: null, photos: 2, claimed: false, hours: false }))).toEqual([
      "Only 4 reviews",
      "3.9 stars",
      "No website",
      "Only 2 photos",
      "Not claimed",
      "No hours",
    ]);
  });
});

describe("matching names and phone numbers", () => {
  it("matches the same business written two ways, and not a different one with the same trade word", () => {
    expect(sameName("Dial Up Plumbing", "Dial Up Plumbing Sydney")).toBe(true);
    expect(sameName("Sydney Plumbing", "Dial Up Plumbing")).toBe(false);
    expect(isNamed(["Bayside Plumbing & Gas", "Dial-Up Plumbing"], "Dial Up Plumbing Sydney")).toBe(2);
  });

  it("matches Australian phone numbers however they're written", () => {
    expect(phoneDigits("+61 2 8999 6125")).toBe("0289996125");
    expect(samePhone("(02) 8999 6125", "+61289996125")).toBe(true);
    expect(samePhone("1300 123 456", "(02) 8999 6125")).toBe(false);
  });
});

describe("the website check", () => {
  const HOME = `<!doctype html><html><head><title>Plumber in Earlwood | Bayside Plumbing</title>
    <meta name="description" content="Bayside Plumbing fixes blocked drains, leaks and hot water in Earlwood and nearby. Upfront prices, 24/7.">
    <meta name="viewport" content="width=device-width">
    <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"x"},{"@type":"Plumber","name":"Bayside Plumbing","telephone":"+61 2 9000 1111","address":{"@type":"PostalAddress","addressLocality":"Earlwood"}}]}</script>
    </head><body><header><a href="tel:0290001111">(02) 9000 1111</a></header><h1>Plumber in Earlwood</h1><a href="/services/blocked-drains">Drains</a></body></html>`;

  it("reads the business details code and the phone at the top", () => {
    expect(readSchema(HOME)).toEqual({ type: "Plumber", name: "Bayside Plumbing", phone: "+61 2 9000 1111", suburb: "Earlwood" });
    expect(readSchema("<p>no code</p>")).toBeNull();
    expect(phoneAtTop(HOME, null)).toBe(true);
    expect(phoneAtTop("<body><p>Call 02 9000 1111</p></body>", "(02) 9000 1111")).toBe(true);
    expect(phoneAtTop("<body><p>Hello</p></body>", "(02) 9000 1111")).toBe(false);
  });

  it("reads Google's speed score for a phone", () => {
    const raw = { tasks: [{ result: [{ categories: { performance: { score: 0.42 } }, audits: { "largest-contentful-paint": { numericValue: 5123 } } }] }] };
    expect(parseLighthouse(raw)).toEqual({ score: 42, lcpSeconds: 5.1 });
    expect(parseLighthouse({ tasks: [{ result: null }] })).toBeNull();
  });

  it("passes and fails each line in plain words", () => {
    const items = siteItems(
      {
        url: "https://x.com.au/",
        title: "Home",
        description: null,
        h1s: [],
        viewport: true,
        telLink: false,
        phoneTop: false,
        pagePhone: null,
        schema: { type: "Organization", name: "Other Name Pty Ltd", phone: null, suburb: null },
        speed: { score: 31, lcpSeconds: 7.2 },
        aiBlocked: ["ChatGPT search"],
        servicePages: [],
        suburbPages: ["/areas/earlwood"],
      },
      { name: "Bayside Plumbing", phone: "(02) 9000 1111", services: 12 },
    );
    const by = Object.fromEntries(items.map((i) => [i.key, i]));
    expect(by.title.ok).toBe(false);
    expect(by.description.have).toBe("None");
    expect(by["phone-top"].ok).toBe(false);
    expect(by.mobile.ok).toBe(true);
    expect(by.speed).toMatchObject({ ok: false, have: "31 out of 100, main part shows in 7.2 s" });
    expect(by.match).toMatchObject({ ok: false, have: "Name on site: Other Name Pty Ltd" });
    expect(by.ai).toMatchObject({ ok: false, have: "Blocks ChatGPT search" });
    expect(by["service-pages"].tip).toContain("lists 12 services");
    expect(by["suburb-pages"].have).toBe("1 suburb page");
    expect(items.every((i) => !/—/.test(`${i.label}${i.have}${i.tip ?? ""}`))).toBe(true);
  });

  it("checks a website end to end, with the sitemap sorted by its addresses when there's no AI", async () => {
    h.pages["https://baysideplumbing.com.au/"] = { status: 200, text: HOME };
    h.pages["https://baysideplumbing.com.au/robots.txt"] = { status: 200, text: "User-agent: OAI-SearchBot\nDisallow: /\n" };
    h.pages["https://baysideplumbing.com.au/sitemap.xml"] = {
      status: 200,
      text: "<urlset><url><loc>https://baysideplumbing.com.au/services/blocked-drains</loc></url><url><loc>https://baysideplumbing.com.au/areas/earlwood</loc></url><url><loc>https://other.com/x</loc></url></urlset>",
    };
    h.answers["dataforseo.x.on-page-lighthouse-live-json"] = { tasks: [{ result: [{ categories: { performance: { score: 0.9 } }, audits: {} }] }] };
    const out = await siteForExtension({ website: "baysideplumbing.com.au/?utm_source=google", name: "Bayside Plumbing", phone: "(02) 9000 1111", services: 3 }, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const by = Object.fromEntries(out.items.map((i) => [i.key, i]));
    expect(by.title.ok).toBe(true);
    expect(by.match).toMatchObject({ ok: true, have: "Name and phone match" });
    expect(by.speed.have).toBe("90 out of 100");
    expect(by.ai.ok).toBe(false);
    expect(by["service-pages"].have).toBe("1 service page");
    expect(by["suburb-pages"].have).toBe("1 suburb page");
    expect(out.total).toBe(out.items.length);
  });

  it("says so when there's no website or it won't open", async () => {
    expect(await siteForExtension({ website: null, name: "x" })).toMatchObject({ ok: false });
    expect(await siteForExtension({ website: "nothere.com.au", name: "x" })).toMatchObject({ ok: false, status: 502 });
    expect(cleanWebsite("http://user:pw@x.com")).toBeNull();
    expect(cleanWebsite("dialupplumbing.com.au/?utm_source=google&utm_medium=organic")).toBe("https://dialupplumbing.com.au/");
  });
});

describe("the AI check", () => {
  it("asks each AI, reads who it names, and lists the sites it used", async () => {
    h.answers["ask:chatgpt"] = { text: "1. Bayside Plumbing & Gas\n2. Dial-Up Plumbing", sources: [{ url: "https://www.hipages.com.au/x" }, { url: "https://dialupplumbing.com.au/" }], products: [], provider: "c" };
    h.answers["ask:gemini"] = { text: "Try Fast Fix Plumbing.", sources: [{ url: "https://hipages.com.au/y" }, { url: "https://www.reddit.com/r/sydney/z" }], products: [], provider: "c" };
    h.answers["ask:aio"] = { text: "", sources: [], products: [], provider: "l", empty: true };
    h.ai = { answers: [{ id: "chatgpt", names: ["Bayside Plumbing & Gas", "Dial-Up Plumbing"] }, { id: "gemini", names: ["Fast Fix Plumbing"] }] };
    const out = await aiForExtension({ name: "Dial Up Plumbing Sydney", website: "dialupplumbing.com.au", trade: "plumber", place: "Earlwood" }, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.question).toBe("best plumber in Earlwood");
    expect(out.engines.map((e) => [e.label, e.you, e.none])).toEqual([
      ["ChatGPT", 2, false],
      ["Gemini", null, false],
      ["Google’s AI answer", null, true],
    ]);
    expect(out.sites[0]).toMatchObject({ domain: "hipages.com.au", engines: 2, kind: "listing" });
    expect(out.sites.find((s) => s.domain === "dialupplumbing.com.au")).toBeUndefined();
    expect(aiSites([[{ url: "https://www.reddit.com/r/a" }]], null)[0].kind).toBe("forum");
  });

  it("needs a search word and a suburb, and says so when no AI answers", async () => {
    expect(await aiForExtension({ name: "X Plumbing", trade: "", place: "Earlwood" })).toMatchObject({ ok: false });
    expect(await aiForExtension({ name: "X Plumbing", trade: "plumber", place: "" })).toMatchObject({ ok: false });
    expect(await aiForExtension({ name: "X Plumbing", trade: "plumber", place: "Earlwood" })).toMatchObject({ ok: false, status: 502 });
  });
});

describe("any area", () => {
  it("lists all 20 with distance, reasons, weak spots and who Google's AI answer names", async () => {
    h.answers["dataforseo.x.serp-google-maps-live-advanced"] = {
      tasks: [
        {
          status_code: 20000,
          result: [
            {
              items: [
                { type: "maps_search", title: "Bayside Plumbing", cid: "1", rating: { value: 4.9, votes_count: 300 }, latitude: -33.92, longitude: 151.13, address: "1 Main St", url: "https://b.com", is_claimed: true, total_photos: 80, work_time: { work_hours: { timetable: { monday: [{}] } } } },
                { type: "maps_search", title: "Quiet Plumbing", cid: "2", rating: { value: 4, votes_count: 3 }, latitude: -33.95, longitude: 151.13, address: "2 Side St" },
              ],
            },
          ],
        },
      ],
    };
    h.answers["ask:aio"] = { text: "Top picks include Bayside Plumbing.", sources: [{ url: "https://www.yelp.com.au/x" }], products: [], provider: "l" };
    const out = await areaForExtension({ keyword: "plumber", lat: -33.92, lng: 151.13 }, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.list.map((r) => [r.place, r.name, r.km, r.inAi])).toEqual([
      [1, "Bayside Plumbing", 0, true],
      [2, "Quiet Plumbing", 3.3, false],
    ]);
    expect(out.list[1].weak).toContain("Only 3 reviews");
    expect(out.ai).toMatchObject({ shown: true, sites: [{ domain: "yelp.com.au", kind: "listing" }] });
  });

  it("needs a suburb when there's no spot", async () => {
    expect(await areaForExtension({ keyword: "plumber" })).toMatchObject({ ok: false });
  });
});

describe("listing sites", () => {
  it("finds the business's own pages on listing sites and gives links to check Bing and Apple by hand", async () => {
    h.answers["serper.web.search"] = {
      organic: [
        { title: "Dial Up Plumbing | Sydney NSW", link: "https://www.facebook.com/Dialupplumbingservices/", snippet: "Dial Up Plumbing is on call 24/7" },
        { title: "Best plumbers in Sydney", link: "https://www.yelp.com.au/search?x", snippet: "Fast Fix Plumbing" },
        { title: "Dial Up Plumbing", link: "https://www.productreview.com.au/listings/dial-up-plumbing", snippet: "reviews" },
      ],
    };
    const out = await listingsForExtension({ name: "Dial Up Plumbing", area: "Earlwood" }, NOW);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const found = Object.fromEntries(out.found.map((f) => [f.name, f.url]));
    expect(found.Facebook).toBe("https://www.facebook.com/Dialupplumbingservices/");
    expect(found.ProductReview).toBe("https://www.productreview.com.au/listings/dial-up-plumbing");
    expect(found.Yelp).toBeNull();
    expect(out.byHand.map((b) => b.name)).toEqual(["Bing Maps", "Apple Maps"]);
    expect(String((h.calls[0].body as { q: string }).q)).toContain('"Dial Up Plumbing" (site:facebook.com OR');
    expect(listingsFound([], "x").every((f) => f.url === null)).toBe(true);
  });
});

describe("saving a lead", () => {
  it("saves a business once and updates it after", async () => {
    const first = await saveLeadForExtension({ cid: "123456", name: "Quiet Plumbing", phone: "0400 000 000", reviews: 3, flags: ["Only 3 reviews", "No website"], place: 7 });
    expect(first).toMatchObject({ ok: true, saved: "new" });
    expect(h.leads[0]).toMatchObject({ cid: "123456", flags: "Only 3 reviews · No website", place: 7 });
    expect(await saveLeadForExtension({ cid: "123456", name: "Quiet Plumbing", note: "Called" })).toMatchObject({ ok: true, saved: "updated" });
    expect(h.leads).toHaveLength(1);
    expect(h.leads[0].note).toBe("Called");
    expect(await saveLeadForExtension({ cid: "abc", name: "X" })).toMatchObject({ ok: false });
  });
});

describe("map pictures for the extension", () => {
  it("only takes real tile addresses", () => {
    expect(cleanTile("13", "7536", "4915.png")).toEqual({ z: 13, x: 7536, y: 4915 });
    expect(cleanTile("2", "1", "1")).toBeNull();
    expect(cleanTile("13", "9000", "1")).toBeNull();
    expect(cleanTile("13", "-1", "1")).toBeNull();
  });

  it("needs Ross's password and fetches the picture from OpenStreetMap with our name on it", async () => {
    const real = globalThis.fetch;
    const seen: { url: string; ua: string | null }[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(url), ua: new Headers(init?.headers).get("user-agent") });
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    try {
      const ask = (key: string | null) =>
        tileLoader({ request: new Request("https://rankwithross.com.au/api/ext-tile/13/7536/4915", { headers: key ? { "x-rwr-key": key } : {} }), params: { z: "13", x: "7536", y: "4915" }, context: {} } as never);
      expect((await ask(null)).status).toBe(401);
      expect(seen).toHaveLength(0);
      const res = await ask("letmein");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(seen[0].url).toBe("https://tile.openstreetmap.org/13/7536/4915.png");
      expect(seen[0].ua).toContain("RankWithRoss");
      await ask("letmein");
      expect(seen).toHaveLength(1); // kept in memory
    } finally {
      globalThis.fetch = real;
    }
  });
});
