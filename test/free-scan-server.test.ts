// The free Tradie Growth Score at rankwithross.com.au/free-scan, server side (app/lib/free-scan.server.ts): starting a
// scan on top of the map check, the private token, the checks, the score that gets saved, Ross's one email, and
// GoHighLevel staying off. The database, the map check, Treg, the website and the email sender are stand-ins: no
// network, no database, nothing sent.

import { beforeEach, describe, expect, it, vi } from "vitest";

type Scan = Record<string, unknown> & { id: string; token: string; heatmapId: string };
type Map = Record<string, unknown> & { id: string; status: string };

const h = vi.hoisted(() => {
  process.env.GEO_ALERT_EMAIL = "ross@geo.test";
  return {
    scans: [] as Record<string, unknown>[],
    maps: [] as Record<string, unknown>[],
    queued: [] as { type: string; payload: Record<string, unknown>; opts: Record<string, unknown> }[],
    handlers: new Map<string, (job: Record<string, unknown>) => Promise<void>>(),
    emails: [] as { to: string[]; subject: string; html: string; key?: string }[],
    starts: [] as Record<string, unknown>[],
    startResult: null as unknown,
    profile: null as unknown,
    site: null as unknown,
    peers: null as unknown,
    // What ChatGPT, Gemini and Google's AI answer: an Error means no answer
    engines: (() => ({ text: "Try Rival Plumbing or Best Plumbers.", sources: [], products: [], provider: "x" })) as (engine: string, q: string) => unknown,
    fetched: [] as string[],
    asked: [] as string[],
  };
});

vi.mock("../app/db.server", () => {
  let n = 0;
  const withMap = (row: Record<string, unknown> | undefined, include?: unknown) =>
    row ? (include ? { ...row, heatmap: h.maps.find((m) => m.id === row.heatmapId) } : row) : null;
  const find = (where: Record<string, unknown>) => h.scans.find((s) => Object.entries(where).every(([k, v]) => s[k] === v));
  return {
    default: {
      freeScan: {
        findUnique: vi.fn(async ({ where, include }: { where: Record<string, unknown>; include?: unknown }) => withMap(find(where), include)),
        upsert: vi.fn(async ({ where, create, update }: { where: { heatmapId: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
          const had = find(where);
          if (had) return Object.assign(had, update);
          const row = {
            id: `scan${++n}`, answers: null, profile: null, website: null, peers: null, ai: null, startedAt: null, finishedAt: null, score: null, pillars: null,
            scoreVersion: null, scoredAt: null, bookClickAt: null, bookedAt: null, emailedAt: null, crmStatus: null, createdAt: new Date("2026-12-13T02:00:00Z"),
            ...create,
          };
          h.scans.push(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = find(where);
          if (!row) throw new Error("no such scan");
          return Object.assign(row, data);
        }),
        updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const rows = h.scans.filter((s) => Object.entries(where).every(([k, v]) => (v === null ? s[k] == null : s[k] === v)));
          rows.forEach((r) => Object.assign(r, data));
          return { count: rows.length };
        }),
      },
      heatmapCheck: { findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.maps.find((m) => m.id === where.id) ?? null) },
    },
  };
});
vi.mock("../app/lib/jobs.server", () => ({
  MAX_ATTEMPTS: 4,
  registerJob: (type: string, fn: (job: Record<string, unknown>) => Promise<void>) => h.handlers.set(type, fn),
  enqueue: vi.fn(async (type: string, payload: Record<string, unknown>, opts: Record<string, unknown> = {}) => {
    if (opts.dedupeKey && h.queued.some((q) => q.opts.dedupeKey === opts.dedupeKey)) return null;
    h.queued.push({ type, payload, opts });
    return null;
  }),
}));
vi.mock("../app/lib/email.server", () => ({
  emailConfigured: () => true,
  sendEmail: vi.fn(async (to: string[], subject: string, html: string, _shop?: string, key?: string) => {
    h.emails.push({ to, subject, html, key });
  }),
}));
vi.mock("../app/lib/heatmap.server", () => ({
  startCheck: vi.fn(async (input: Record<string, unknown>) => {
    h.starts.push(input);
    return h.startResult;
  }),
  pickBusiness: vi.fn(async () => ({ status: 200, result: { ok: true, state: "running", id: "map1" } })),
}));
vi.mock("../app/lib/treg.server", () => ({
  tregCall: vi.fn(async () => {
    if (h.profile instanceof Error) throw h.profile;
    return h.profile;
  }),
  askEngine: vi.fn(async (engine: string, q: string) => {
    h.asked.push(`${engine}: ${q}`);
    const out = h.engines(engine, q);
    if (out instanceof Error) throw out;
    return out;
  }),
}));
vi.mock("../app/lib/check.server", () => ({
  safeFetch: vi.fn(async (url: string) => {
    h.fetched.push(url);
    if (h.site instanceof Error) throw h.site;
    return { status: 200, url, text: h.site };
  }),
}));
vi.mock("../app/lib/extension.server", () => ({ mapList: vi.fn(async () => h.peers) }));
vi.mock("../app/lib/ai.server", () => ({ aiConfigured: () => false, askJson: vi.fn() }));

import { crmOn, markStep, runScan, saveAnswers, scanStatus, startScan, syncToCrm, type ScanInput } from "../app/lib/free-scan.server";
import { FREE_SCAN_CONSENT, MARKETING_CONSENT } from "../app/lib/free-scan";

const NO_AD = { utmSource: null, utmMedium: null, utmCampaign: "RWR free scan", utmContent: "leaky bucket 1", utmTerm: null, fbclid: true, referrer: null };
const input = (over: Partial<ScanInput> = {}): ScanInput => ({
  firstName: "Sam",
  mobile: "0400 123 456",
  business: "Sams Plumbing",
  cid: "111",
  asked: "sams plumb",
  timeZone: "Australia/Perth",
  suburb: "",
  marketing: "",
  honeypot: "",
  ad: NO_AD,
  ip: "1.2.3.4",
  ...over,
});
const theMap = (over: Partial<Map> = {}): Map => ({
  id: "map1", firstName: "Sam", phone: "+61400123456", query: "Sams Plumbing", status: "running", keyword: "plumber", cid: "111", placeId: null,
  business: "Sams Plumbing", address: "1 Main St, Joondalup WA 6027", suburb: null, category: "Plumber", rating: 4.7, reviews: 12, lat: -31.74, lng: 115.77,
  points: Array.from({ length: 49 }, (_, i) => (i < 20 ? 2 : i < 30 ? 8 : 0)), done: 49, consentText: FREE_SCAN_CONSENT, utmSource: null, utmMedium: null,
  utmCampaign: "RWR free scan", utmContent: "leaky bucket 1", utmTerm: null, fbclid: true, referrer: null,
  ...over,
});
const GOOD_SITE = `<meta name="viewport" content="width=device-width"><a href="tel:0400111222">Call</a><a href="/get-a-quote">Get a quote</a>`;
const peer = (reviews: number, cid: string) => ({ cid, placeId: null, name: `Rival ${cid}`, reviews });

beforeEach(() => {
  h.scans.length = 0;
  h.maps.length = 0;
  h.queued.length = 0;
  h.emails.length = 0;
  h.starts.length = 0;
  h.fetched.length = 0;
  h.asked.length = 0;
  h.startResult = { status: 200, result: { ok: true, state: "running", id: "map1" } };
  h.profile = { place_results: { title: "Sams Plumbing", website: "https://samsplumbing.com.au/", rating: 4.8, reviews: 14 } };
  h.site = GOOD_SITE;
  h.peers = [peer(14, "111"), peer(10, "a"), peer(20, "b"), peer(30, "c"), peer(40, "d"), peer(50, "e")];
  h.engines = (engine) => ({ text: engine === "chatgpt" ? "Sams Plumbing is a good pick." : "Try Rival Plumbing.", sources: [], products: [], provider: "x" });
  delete process.env.FREE_SCAN_CRM;
});

const scan = () => h.scans[0] as Scan;

describe("starting a scan", () => {
  it("refuses a mobile that isn't Australian before anything is saved or looked up", async () => {
    const out = await startScan(input({ mobile: "08 9123 4567" }));
    expect(out.status).toBe(422);
    expect(out.result).toMatchObject({ ok: false, field: "phone" });
    expect(h.starts).toHaveLength(0);
    expect(h.scans).toHaveLength(0);
  });

  it("starts the map check with the mobile as +61 and the free scan's own consent words, then queues the checks", async () => {
    const out = await startScan(input({ marketing: "yes" }), new Date("2026-12-13T02:00:00Z"));
    expect(out.status).toBe(200);
    expect(h.starts[0]).toMatchObject({ phone: "+61400123456", consent: FREE_SCAN_CONSENT, cid: "111", asked: "sams plumb" });
    expect(scan()).toMatchObject({ heatmapId: "map1", mobile: "+61400123456", marketingOk: true, marketingText: MARKETING_CONSENT });
    expect(scan().token).toMatch(/^[\w-]{24}$/);
    expect(out.result).toMatchObject({ ok: true, state: "running", token: scan().token });
    expect(h.queued.map((q) => q.type)).toEqual(["freescan.notice", "freescan.run"]);
    expect(h.queued[0].opts.runAfter).toEqual(new Date("2026-12-13T02:10:00Z"));
    expect(h.queued[1].opts.dedupeKey).toBe(`freescan:${scan().id}`);
  });

  it("keeps one scan and one token when the same person fixes something (the map check reuses its row)", async () => {
    h.startResult = { status: 200, result: { ok: true, state: "suburb", id: "map1", business: { cid: "111", name: "Sams Plumbing" } } };
    const first = await startScan(input());
    expect(h.queued.map((q) => q.type)).toEqual(["freescan.notice"]); // no checks until we have their suburb
    h.startResult = { status: 200, result: { ok: true, state: "running", id: "map1" } };
    const second = await startScan(input({ suburb: "Joondalup" }));
    expect(h.scans).toHaveLength(1);
    expect((second.result as { token: string }).token).toBe((first.result as { token: string }).token);
    expect(h.queued.map((q) => q.type)).toEqual(["freescan.notice", "freescan.run"]); // the 10 minute email is queued once
  });

  it("passes the map check's own errors and limits straight back", async () => {
    h.startResult = { status: 429, result: { ok: false, error: "Too many checks" } };
    expect(await startScan(input())).toEqual({ status: 429, result: { ok: false, error: "Too many checks" } });
    expect(h.scans).toHaveLength(0);
  });

  it("on today's limit, runs nothing and tells Ross once", async () => {
    h.startResult = { status: 200, result: { ok: true, state: "capped", id: "map1" } };
    h.maps.push(theMap({ status: "capped", points: null, done: 0 }));
    await startScan(input());
    await vi.waitFor(() => expect(h.emails).toHaveLength(1));
    expect(h.emails[0].subject).toBe("Free scan waiting for you: Sam, Sams Plumbing");
    expect(h.emails[0].key).toBe(`freescan:${scan().id}:capped`);
    expect(h.queued.map((q) => q.type)).toEqual(["freescan.notice"]);
    // The 10 minute job doesn't email again.
    await h.handlers.get("freescan.notice")!({ payload: { id: scan().id }, attempts: 1 });
    expect(h.emails).toHaveLength(1);
  });
});

describe("the page's view", () => {
  it("needs the scan's own token, and never shows the mobile", async () => {
    await startScan(input());
    h.maps.push(theMap());
    expect((await scanStatus("nope")).status).toBe(404);
    expect((await scanStatus("x".repeat(24))).status).toBe(404);
    const out = await scanStatus(scan().token);
    expect(out.status).toBe(200);
    expect(JSON.stringify(out.result)).not.toContain("400123456");
    expect(out.result).toMatchObject({ ok: true, scan: { status: "running", firstName: "Sam", mapId: "map1" } });
  });

  it("saves their two answers, and lets them change one without losing the other", async () => {
    await startScan(input());
    h.maps.push(theMap());
    await saveAnswers(scan().token, "yes", null);
    await saveAnswers(scan().token, "maybe", "no");
    expect(scan().answers).toEqual({ missedCall: "yes", quoteFollowUp: "no" });
    await saveAnswers(scan().token, "no", undefined);
    expect(scan().answers).toEqual({ missedCall: "no", quoteFollowUp: "no" });
  });

  it("notes Book a call once, and nothing else", async () => {
    await startScan(input());
    await markStep(scan().token, "book", new Date("2026-12-13T03:00:00Z"));
    await markStep(scan().token, "book", new Date("2026-12-13T04:00:00Z"));
    await markStep(scan().token, "video");
    await markStep(scan().token, "delete-everything");
    expect(scan().bookClickAt).toEqual(new Date("2026-12-13T03:00:00Z"));
    expect(scan()).not.toHaveProperty("videoAt");
  });
});

describe("the checks", () => {
  it("checks the website, reviews nearby and AI answers, saves the score and emails Ross once", async () => {
    await startScan(input());
    h.maps.push(theMap({ status: "done" }));
    await saveAnswers(scan().token, "yes", "yes");
    await runScan(scan().id);

    expect(h.fetched).toEqual(["https://samsplumbing.com.au/"]);
    expect(scan().website).toMatchObject({ state: "ok", phoneReady: true, tapToCall: true, enquiry: true });
    // Their own listing is left out of the businesses they're compared with.
    expect(scan().peers).toEqual({ state: "ok", keyword: "plumber", counts: [10, 20, 30, 40, 50] });
    // Six questions: 2 questions x ChatGPT, Gemini and Google's AI, about the trade and suburb only.
    expect(h.asked).toHaveLength(6);
    expect(h.asked.every((q) => /plumber/.test(q) && /Joondalup/.test(q) && !/Sams/.test(q))).toBe(true);
    const ai = scan().ai as { answers: { named: boolean }[] };
    expect(ai.answers.filter((a) => a.named)).toHaveLength(2); // ChatGPT named them in both questions

    // site 25, map 25 x 30/49, reviews 10 x 4.8/5 + 15 x 14/30, AI 25 x 2/6
    const exact = 25 + (25 * 30) / 49 + (9.6 + (15 * 14) / 30) + 25 / 3;
    expect(scan().score).toBe(Math.round(exact));
    expect(scan().scoreVersion).toBe("tgs-1");
    expect(scan().finishedAt).toBeInstanceOf(Date);
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0].subject).toBe(`Free scan: Sam from Sams Plumbing scored ${Math.round(exact)}/100`);
    expect(h.emails[0].html).toContain('href="tel:+61400123456"');
    expect(h.emails[0].html).toContain("0400 123 456");
    expect(h.emails[0].html).toContain("<b>Came from:</b> leaky bucket 1"); // the ad's name
    expect(h.emails[0].key).toBe(`freescan:${scan().id}:result`);

    // Run again (a retry, or a second worker): nothing is checked or sent twice.
    await runScan(scan().id);
    expect(h.fetched).toHaveLength(1);
    expect(h.emails).toHaveLength(1);
    // GoHighLevel is off in tests and development, even when switched on.
    process.env.FREE_SCAN_CRM = "on";
    process.env.GHL_TOKEN = "t";
    process.env.GHL_LOCATION_ID = "l";
    expect(crmOn()).toBe(false);
    await syncToCrm(scan().id);
    expect(scan().crmStatus).toBeNull();
    expect(h.queued.some((q) => q.type === "freescan.crm")).toBe(false);
    delete process.env.GHL_TOKEN;
    delete process.env.GHL_LOCATION_ID;
  });

  it("gives no full score when the map failed, and says so to Ross", async () => {
    await startScan(input());
    h.maps.push(theMap({ status: "failed", points: Array(49).fill(-1) }));
    await saveAnswers(scan().token, "no", "no");
    await runScan(scan().id);
    expect(scan().peers).toEqual({ state: "failed" });
    expect(scan().ai).toMatchObject({ state: "failed" });
    expect(scan().score).toBeNull();
    expect(h.emails[0].subject).toBe("Free scan: Sam from Sams Plumbing (partly checked)");
    expect(h.emails[0].html).toContain("Google Maps: not complete");
    const view = await scanStatus(scan().token);
    expect(view.result).toMatchObject({ scan: { status: "done", result: { total: null, complete: false } } });
  });

  it("counts no website on the Google profile as a real 0, and never opens a site it can't trust", async () => {
    h.profile = { place_results: { title: "Sams Plumbing", rating: 4.8, reviews: 14 } };
    await startScan(input());
    h.maps.push(theMap({ status: "done" }));
    await runScan(scan().id);
    expect(scan().website).toEqual({ state: "none" });
    expect(h.fetched).toHaveLength(0);

    h.scans.length = 0;
    h.profile = { place_results: { title: "Sams Plumbing", website: "https://user:pw@samsplumbing.com.au:8443/", rating: 4.8, reviews: 14 } };
    await startScan(input());
    await runScan(scan().id);
    expect(scan().website).toMatchObject({ state: "failed" });
    expect(h.fetched).toHaveLength(0);
  });

  it("marks the website unknown (never 0) when it won't open", async () => {
    h.site = new Error("timeout");
    await startScan(input());
    h.maps.push(theMap({ status: "done" }));
    await runScan(scan().id);
    expect(scan().website).toEqual({ state: "failed", url: "https://samsplumbing.com.au/" });
    expect(scan().score).toBeNull();
  });

  it("on its last try, finishes with what it has instead of leaving the page waiting", async () => {
    await startScan(input());
    h.maps.push(theMap({ status: "done" }));
    const db = (await import("../app/db.server")).default as unknown as { freeScan: { findUnique: ReturnType<typeof vi.fn> } };
    db.freeScan.findUnique.mockRejectedValueOnce(new Error("database blip"));
    const run = h.handlers.get("freescan.run")!;
    await expect(run({ payload: { id: scan().id }, attempts: 1 })).rejects.toThrow("database blip");
    db.freeScan.findUnique.mockRejectedValueOnce(new Error("database blip"));
    await run({ payload: { id: scan().id }, attempts: 4 });
    expect(scan().finishedAt).toBeInstanceOf(Date);
    expect(scan().website).toEqual({ state: "failed", url: null });
    expect(h.emails).toHaveLength(1);
  });
});

describe("someone who never picked their business", () => {
  it("is emailed to Ross after 10 minutes, once", async () => {
    h.startResult = { status: 200, result: { ok: true, state: "pick", id: "map1", candidates: [] } };
    await startScan(input({ cid: "" }));
    h.maps.push(theMap({ status: "pick", business: null, address: null, keyword: "", points: null, done: 0 }));
    const notice = h.handlers.get("freescan.notice")!;
    await notice({ payload: { id: scan().id }, attempts: 1 });
    await notice({ payload: { id: scan().id }, attempts: 1 });
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0].subject).toBe("Free scan: Sam didn't pick a business (“Sams Plumbing”)");
    expect(h.emails[0].html).toContain("did not pick their business");
  });
});
