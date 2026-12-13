// rankwithross.com.au/book, the book-a-call page (Ross, 3 Nov 2026): the free times (Ross's hours in Perth, minus his busy
// times), the page with and without his Google Calendar connected, and booking a call (checks, the Google Calendar
// event with a Meet link, a time someone just took, the per-IP limit, Ross's email). Google and the database are
// stand-ins: no network, no database.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";

const h = vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = "client-id";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GEO_ALERT_EMAIL = "ross@geo.test";
  process.env.CHECK_IP_SECRET = "test-secret";
  return {
    link: null as null | { id: string; email: string; refreshToken: string; updatedAt: Date },
    busy: [] as { start: string; end: string }[],
    events: [] as { url: string; body: Record<string, unknown> }[],
    emails: [] as unknown[][], // emails to Ross
    leads: [] as { to: string[]; subject: string; html: string; text?: string; from?: string; attachments?: { filename: string; content: Buffer }[] }[], // emails to the person who booked
    emailFails: false,
    counted: [] as Record<string, unknown>[],
    calls: [] as Record<string, unknown>[],
    maps: {} as Record<string, Record<string, unknown>>,
    scansBooked: [] as Record<string, unknown>[],
  };
});

vi.mock("../app/db.server", () => ({
  default: {
    calendarLink: {
      findUnique: vi.fn(async () => h.link),
      upsert: vi.fn(async ({ create }: { create: { id: string; email: string; refreshToken: string } }) => (h.link = { ...create, updatedAt: new Date() })),
    },
    bookEvent: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => h.counted.push(data)),
    },
    callBooking: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => h.calls.push(data)),
    },
    heatmapCheck: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => h.maps[where.id] ?? null),
    },
    freeScan: {
      updateMany: vi.fn(async ({ where, data }: { where: { heatmapId: string }; data: Record<string, unknown> }) => {
        h.scansBooked.push({ ...where, ...data });
        return { count: 1 };
      }),
    },
  },
}));
vi.mock("../app/lib/email.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/lib/email.server")>()),
  emailConfigured: vi.fn(() => true),
  sendEmail: vi.fn(async (...args: unknown[]) => {
    h.emails.push(args);
  }),
  sendEmailMessage: vi.fn(async (m: { to: string[]; subject: string; html: string; text?: string; from?: string; attachments?: { filename: string; content: Buffer }[] }) => {
    if (!m.to.includes("ross@geo.test")) {
      if (h.emailFails) throw new Error("Resend: 500");
      h.leads.push(m);
      return { duplicate: false };
    }
    h.emails.push([m.to, m.subject, m.html, m.from]);
    return { duplicate: false };
  }),
}));

import { CALL, SALES, fitSales, leadTime, leadZone, openSlots, rossTime, rossTimeShort, theirTime } from "../app/lib/booking";
import { bookCall, callEmail, callIcs, connectCalendar, consentUrl, freeSlots } from "../app/lib/booking.server";
import * as email from "../app/lib/email.server";
import { env } from "../app/lib/env.server";
import { action, loader } from "../app/routes/book";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const NOW = new Date("2026-11-03T00:00:00Z"); // Tuesday 3 November, 8:00 am in Perth

vi.stubGlobal(
  "fetch",
  vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body));
      if (form.get("grant_type") === "authorization_code") {
        const idToken = `x.${Buffer.from(JSON.stringify({ email: "ross@gmail.test" })).toString("base64url")}.y`;
        return Response.json({ access_token: "at", refresh_token: "rt-new", expires_in: 3600, id_token: idToken });
      }
      return Response.json({ access_token: "at", expires_in: 3600 });
    }
    if (u === "https://www.googleapis.com/calendar/v3/freeBusy") return Response.json({ calendars: { primary: { busy: h.busy } } });
    if (u.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events")) {
      h.events.push({ url: u, body: JSON.parse(String(init?.body)) });
      return Response.json({ id: "ev1", hangoutLink: "https://meet.google.com/abc-defg-hij" });
    }
    return new Response("not found", { status: 404 });
  }),
);

beforeEach(() => {
  h.link = { id: "booking", email: "ross@gmail.test", refreshToken: "rt", updatedAt: new Date() };
  h.busy = [];
  h.events = [];
  h.emails = [];
  h.leads = [];
  h.emailFails = false;
  h.counted = [];
  h.calls = [];
  h.maps = {};
  env.googleClientId = "client-id";
});

describe("free times", () => {
  it("are 15-minute calls starting every half hour, Monday to Friday, 9 am to 5 pm Perth, from 4 hours ahead to 2 weeks out", () => {
    const slots = openSlots(NOW, []);
    // Tuesday: from 12:00 pm (8 am + 4 hours) to the 4:30 pm call; then 9 more weekdays of 16 calls each
    expect(slots).toHaveLength(10 + 9 * 16);
    expect(slots[0]).toBe("2026-11-03T04:00:00.000Z"); // 12:00 pm Perth
    expect(slots.at(-1)).toBe("2026-11-16T08:30:00.000Z"); // Monday 16 November, 4:30 pm Perth
    const perth = (iso: string) => new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Perth", weekday: "short", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
    for (const s of slots) {
      expect(perth(s)).toMatch(/^(Mon|Tue|Wed|Thu|Fri) (09|1[0-6]):(00|30)$/);
    }
    expect(CALL.minutes).toBe(15);
    expect(CALL.every).toBe(30);
  });

  it("skip anything that touches a busy time in Ross's calendar", () => {
    h.busy = [];
    const slots = openSlots(NOW, [
      { start: Date.parse("2026-11-03T05:00:00Z"), end: Date.parse("2026-11-03T06:00:00Z") }, // 1 to 2 pm Perth
      { start: Date.parse("2026-11-03T06:05:00Z"), end: Date.parse("2026-11-03T06:10:00Z") }, // inside the 2 pm call
    ]);
    expect(slots).not.toContain("2026-11-03T05:00:00.000Z");
    expect(slots).not.toContain("2026-11-03T05:30:00.000Z");
    expect(slots).not.toContain("2026-11-03T06:00:00.000Z");
    expect(slots).toContain("2026-11-03T04:30:00.000Z"); // 12:30 pm ends as the busy time starts
    expect(slots).toContain("2026-11-03T06:30:00.000Z");
  });

  it("follow the clocks where they change (Sydney's daylight saving starts 4 October 2026)", () => {
    const sydney = { ...CALL, timeZone: "Australia/Sydney" };
    const slots = openSlots(new Date("2026-10-02T00:00:00Z"), [], sydney); // Friday 10 am in Sydney
    expect(slots[0]).toBe("2026-10-02T04:00:00.000Z"); // Friday 2 pm (UTC+10)
    expect(slots).toContain("2026-10-04T22:00:00.000Z"); // Monday 9 am (UTC+11)
  });

  it("read in Ross's own time for his email", () => {
    expect(rossTime("2026-11-03T04:00:00.000Z")).toBe("Tuesday 3 November, 12:00 pm");
    expect(rossTimeShort("2026-12-07T02:00:00.000Z")).toBe("Mon 7 Dec, 10:00 am");
  });
});

describe("the page", () => {
  const call = (url = "https://geo.test/book") => loader({ request: new Request(url), params: {}, context: {} } as unknown as LoaderFunctionArgs) as Promise<Response>;

  it("asks people to text Ross while his calendar isn't connected", async () => {
    h.link = null;
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('<script type="application/json" id="slots">null</script>');
    expect(html).toContain("<h2>Text Ross to pick a time</h2>");
    expect(html).toContain('href="sms:+61400369865"');
  });

  it("is one page with one job: book a call, in the home page's look, kept out of search", async () => {
    const html = await (await call()).text();
    expect(html).toContain("<title>Book a call with Ross · Rank with Ross</title>");
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain('<h1 class="h1">Book a call <b>with Ross.</b></h1>');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).toContain('<link rel="canonical" href="https://rankwithross.com.au/book">');
    // no menu: the only links are home, privacy, terms, texting Ross and (for stores too small to book) the free check
    const links = [...new Set([...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1]))].sort();
    expect(links).toEqual(["/", "/privacy", "/privacy#cookies", "/terms", "/tools/ai-visibility-checker", "sms:+61400369865"]);
    // Ross (3 Nov 2026): next to his name, "Want to txt Ross instead?" with the number in purple
    expect(html).toContain('<span class="who-txt">Want to txt Ross instead? <a href="sms:+61400369865">0400 369 865</a></span>');
    expect(html).toContain(".who-txt a{color:var(--accent-ink);");
    // the route filled everything in
    expect(html).not.toMatch(/__[A-Z_]+__|<!-- (META_PIXEL|COOKIE_SCRIPT) -->/);
    expect(html).toMatch(/<img src="[^"]*ross[^"]*\.webp" alt=""/);
    // the true promises from the home page, and Ross's rules: no em dashes
    expect(html).toContain("Full refund if you’re not happy after month 1");
    expect(html).toContain("</svg>No lock-in contract</li>");
    // Ross (3 Nov 2026): the line under the calendar, and a 15-minute call to match it
    expect(html).toContain('<p class="intro" hidden>15 minute <b>FREE</b> introduction call. No obligation.</p>');
    expect(html).toContain("</svg>15 minutes</span>");
    expect(html).not.toContain("30 minutes");
    expect(html).not.toContain("Can’t find a time");
    expect(html).toContain("A$397 a month, and we do the work");
    expect(html).not.toContain("—");
    expect(html).not.toMatch(/ – /);
  });

  it("has the home page's Meta pixel and cookie notice, and tells Meta Lead and Schedule when a call is booked", async () => {
    const html = await (await call()).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain(readFileSync(join(ROOT, "design", "overview", "pixel-head.js"), "utf8").trim());
    expect(html).toContain('<div class="ck" id="ck" role="region" aria-label="Cookies" hidden>');
    expect(html).toContain(readFileSync(join(ROOT, "design", "overview", "parts", "47-cookies.js"), "utf8").trim());
    expect(html).toContain("if (meta()) { meta()('track', 'Lead', { content_name: 'book a call' }); meta()('track', 'Schedule', { content_name: 'book a call' }); }");
    // a fit (Shopify brand, A$5,000 or more) tells Meta once a visit, so the ads can learn who books (Ross, 7 Nov 2026)
    expect(html).toContain("if (fit && !toldMeta && meta()) {");
    expect(html).toContain("meta()('track', 'SubmitApplication', { content_name: 'fits' });");
    expect(html).not.toContain("facebook.com/tr?");
  });

  it("counts the visit for Ross's ad chart once the page is on screen, with the ad's tags and the site that sent them", async () => {
    const html = await (await call()).text();
    expect(html).toContain("document.visibilityState !== 'visible'");
    expect(html).toContain("navigator.sendBeacon('/book', body)");
    expect(html).toContain("body = new URLSearchParams({ seen: '1' })");
    // the counter isn't inside the calendar's script, which stops early when the calendar isn't connected
    expect(html.indexOf("sendBeacon")).toBeLessThan(html.indexOf("var slots = null"));
    // a booking sends the same tags
    expect(html.match(/if \(q\.get\('fbclid'\)\) body\.set\('fb', '1'\);/g)).toHaveLength(2);
  });

  it("asks two questions before the times, and only shows them to a Shopify brand selling A$5,000 or more a month (Ross, 6 Nov 2026)", async () => {
    const html = await (await call()).text();
    expect(html).toContain('<h2 class="cal-h" id="q-shop">Do you have a Shopify brand?</h2>');
    expect(html).toContain('data-shopify="yes" aria-pressed="false">Yes</button>');
    expect(html).toContain('data-shopify="no" aria-pressed="false">No</button>');
    expect(html).toContain('<label class="cal-h" for="sales">How much does your store sell each month?</label>');
    // the drop-down's choices are SALES, and only "Under A$5,000" is too small
    const options = [...html.matchAll(/<option value="([^"]*)"( data-small)?>([^<]*)<\/option>/g)].map((m) => [m[1], !m[2], m[3]]);
    expect(options).toEqual([["", true, "Pick one"], ...SALES.map((o) => [o.value, o.fit, o.label])]);
    expect(SALES.filter((o) => !o.fit).map((o) => o.label)).toEqual(["Under A$5,000"]);
    // the times start hidden; the questions decide
    expect(html).toContain('<div class="has-times" hidden>');
    expect(html).toContain("var fit = shopify === 'yes' && !!salesEl.value && !small;");
    expect(html).toContain("on.querySelector('.has-times').hidden = !fit || !order.length;");
    // a kind note for anyone else
    expect(html).toContain("Right now we only help Shopify brands. Moving to Shopify soon? Text Ross on");
    expect(html).toContain("Right now we help stores that sell A$5,000 or more a month.");
    expect(html).toContain('<a class="btn btn-sec btn-sm" href="/tools/ai-visibility-checker">Try the free check</a>');
    // the answers go with the booking
    expect(html).toContain("var body = withAd(niche ? { start: chosen, for: niche } : { start: chosen, shopify: shopify, sales: salesEl.value });");
    // and everyone's answers are counted, even if they don't book (once a person a day, no name)
    expect(html).toContain("navigator.sendBeacon('/book', withAd({ answered: '1', shopify: shopify, sales: noShop ? '' : salesEl.value }))");
  });

  it("lists Ross's free times once his calendar is connected", async () => {
    const html = await (await call()).text();
    const json = /<script type="application\/json" id="slots">([^<]*)<\/script>/.exec(html)?.[1];
    const slots = JSON.parse(json!) as string[];
    expect(Array.isArray(slots)).toBe(true);
    expect(slots.length).toBeGreaterThan(0);
    expect(await freeSlots(NOW)).toHaveLength(154);
  });

  it("falls back to texting Ross when Google can't be reached", async () => {
    h.link = { id: "booking", email: "", refreshToken: "rt-broken", updatedAt: new Date() };
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect(await freeSlots(NOW)).toBeNull();
    // Ross hears about it (19 Nov 2026), once every 6 hours at most
    expect(h.emails).toHaveLength(1);
    const [to, subject, html, from] = h.emails[0] as [string[], string, string, string];
    expect(to).toEqual(["ross@geo.test"]);
    expect(from).toBe("Rank with Ross <ross@rankwithross.com.au>");
    expect(subject).toBe("Your booking page can't see your calendar");
    expect(html).toContain("/dash/admin/system");
    expect(html).toContain("invalid_grant");
    vi.mocked(fetch).mockImplementationOnce(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect(await freeSlots(new Date(NOW.getTime() + 3_600_000))).toBeNull();
    expect(h.emails).toHaveLength(1);
  });
});

describe("booking a call", () => {
  const good = { start: "2026-11-04T01:00:00.000Z", name: "Jane Smith", email: "Jane@ShopJane.com.au", store: "shopjane.com.au", shopify: "yes", sales: "20k-50k", ip: "203.0.113.1" };

  it("only books a Shopify brand selling A$5,000 or more a month", async () => {
    expect(fitSales("yes", "5k-20k")).toBe("A$5,000 to A$20,000");
    expect(fitSales("yes", "over-100k")).toBe("Over A$100,000");
    expect(fitSales("yes", "under-5k")).toBeNull();
    expect(fitSales("no", "50k-100k")).toBeNull();
    expect(fitSales(null, null)).toBeNull();
    expect(fitSales("yes", "a lot")).toBeNull();
    for (const answers of [{ shopify: "no" }, { sales: "under-5k" }, { shopify: undefined }, { sales: undefined }]) {
      const out = await bookCall({ ...good, ...answers, ip: "203.0.113.70" }, NOW);
      expect(out.status).toBe(400);
      expect(out.result).toMatchObject({ ok: false, error: expect.stringContaining("two questions") });
    }
    expect(h.events).toHaveLength(0);
  });

  it("adds it to Ross's calendar with a Meet link, invites the person and emails Ross", async () => {
    const out = await bookCall({ ...good, from: { utm_source: "facebook", utm_campaign: "waitlist" } }, NOW);
    expect(out).toEqual({ status: 200, result: { ok: true, start: good.start, email: "jane@shopjane.com.au" } });
    expect(h.events).toHaveLength(1);
    const { url, body } = h.events[0];
    // Google sends no invite (its invite gives Ross's Perth time): we email the person their own time (7 Dec 2026)
    expect(url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=none");
    expect(body).toMatchObject({
      summary: "Rank with Ross call: Ross and Jane Smith",
      start: { dateTime: "2026-11-04T01:00:00.000Z" },
      end: { dateTime: "2026-11-04T01:15:00.000Z" }, // a 15-minute call
      attendees: [{ email: "jane@shopjane.com.au", displayName: "Jane Smith" }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } },
    });
    expect(String(body.description)).toContain("Store: shopjane.com.au\nShopify brand: Yes\nSells a month: A$20,000 to A$50,000");
    // the ad tags go to Ross only, not into the invite the person sees
    expect(String(body.description)).not.toContain("facebook");
    expect(h.emails).toHaveLength(1);
    const [to, subject, html, from] = h.emails[0] as [string[], string, string, string];
    expect(to).toEqual(["ross@geo.test"]);
    expect(from).toBe("Rank with Ross <ross@rankwithross.com.au>"); // Ross's own address (19 Nov 2026)
    // the day and time lead the subject and the email (Ross, 6 Dec 2026: "so i can see it at a glance")
    expect(subject).toBe("Wed 4 Nov, 9:00 am: call booked with Jane Smith");
    expect(html.startsWith('<p style="margin:0;font-size:24px;font-weight:700">Wednesday 4 November, 9:00 am</p>')).toBe(true);
    expect(html).toContain("Your time (Perth). It's in your Google Calendar with a Meet link.");
    expect(html).toContain("We emailed them the time as Wednesday 4 November, 9:00 am Perth time, with the Meet link.");
    expect(html).toContain("utm_source=facebook, utm_campaign=waitlist");
    expect(html).toContain("<b>Shopify brand:</b> Yes<br><b>Sells a month:</b> A$20,000 to A$50,000");
  });

  it("keeps the call and the answers for Admin > Calls (Ross, 6 Nov 2026)", async () => {
    const ad = { utmSource: "facebook", utmMedium: "paid", utmCampaign: "FP - leads", utmContent: "peacelily_video", utmTerm: null, fbclid: true, referrer: "m.facebook.com" };
    expect((await bookCall({ ...good, ip: "203.0.113.80", ad }, NOW)).status).toBe(200);
    expect(h.calls).toEqual([
      {
        startsAt: new Date(good.start),
        name: "Jane Smith",
        email: "jane@shopjane.com.au",
        store: "shopjane.com.au",
        sales: "20k-50k",
        utmSource: "facebook",
        utmCampaign: "FP - leads",
        utmContent: "peacelily_video",
        referrer: "m.facebook.com",
      },
    ]);
    // nothing is kept for a refused booking or a bot
    await bookCall({ ...good, sales: "under-5k", ip: "203.0.113.81" }, NOW);
    await bookCall({ ...good, honeypot: "spam.com", ip: "203.0.113.82" }, NOW);
    expect(h.calls).toHaveLength(1);
  });

  it("counts a booked call for the ad chart, with the ad's tags and no name or email", async () => {
    const ad = { utmSource: "facebook", utmMedium: null, utmCampaign: null, utmContent: "50_million", utmTerm: null, fbclid: true, referrer: "m.facebook.com" };
    expect((await bookCall({ ...good, ip: "203.0.113.60", ad }, NOW)).status).toBe(200);
    expect(h.counted).toEqual([{ kind: "booked", ...ad, shopify: "yes", sales: "20k-50k", createdAt: expect.any(Date) }]);
    // a bot that filled the hidden field isn't counted
    await bookCall({ ...good, ip: "203.0.113.61", honeypot: "spam.com", ad }, NOW);
    expect(h.counted).toHaveLength(1);
  });

  it("checks the name, email and store website first", async () => {
    expect((await bookCall({ ...good, name: " " }, NOW)).result).toMatchObject({ ok: false, error: "Please enter your name." });
    expect((await bookCall({ ...good, email: "jane@" }, NOW)).result).toMatchObject({ ok: false, error: expect.stringContaining("real email") });
    expect((await bookCall({ ...good, store: "my store" }, NOW)).result).toMatchObject({ ok: false, error: expect.stringContaining("store’s website") });
    expect(h.events).toHaveLength(0);
  });

  it("says yes to a bot that filled the hidden field, and books nothing", async () => {
    expect((await bookCall({ ...good, honeypot: "spam.com", ip: "203.0.113.9" }, NOW)).result).toMatchObject({ ok: true });
    expect(h.events).toHaveLength(0);
  });

  it("refuses a time someone just took, or that was never free, and sends the new free times", async () => {
    h.busy = [{ start: "2026-11-04T01:00:00Z", end: "2026-11-04T01:30:00Z" }];
    const taken = await bookCall({ ...good, ip: "203.0.113.2" }, NOW);
    expect(taken.status).toBe(409);
    expect(taken.result).toMatchObject({ ok: false, error: expect.stringContaining("just taken") });
    expect((taken.result as { slots: string[] }).slots).not.toContain(good.start);
    expect((await bookCall({ ...good, start: "2026-11-07T01:00:00.000Z", ip: "203.0.113.2" }, NOW)).status).toBe(409); // a Saturday
    expect(h.events).toHaveLength(0);
  });

  it("takes at most 3 bookings a day from one IP", async () => {
    const ip = "203.0.113.50";
    const slots = openSlots(NOW, []);
    for (let i = 0; i < 3; i++) expect((await bookCall({ ...good, start: slots[i], ip }, NOW)).status).toBe(200);
    expect((await bookCall({ ...good, start: slots[3], ip }, NOW)).status).toBe(429);
  });

  it("says text Ross when his calendar isn't connected", async () => {
    h.link = null;
    expect((await bookCall({ ...good, ip: "203.0.113.3" }, NOW)).result).toMatchObject({ ok: false, error: expect.stringContaining("text Ross") });
  });

  it("refuses posts from other websites", async () => {
    const request = new Request("https://geo.test/book", { method: "POST", headers: { "sec-fetch-site": "cross-site", "content-type": "application/x-www-form-urlencoded" }, body: "name=x" });
    const res = (await action({ request, params: {}, context: {} } as unknown as ActionFunctionArgs)) as Response;
    expect(res.status).toBe(403);
  });
});

describe("connecting Ross's Google Calendar", () => {
  it("asks Google for a refresh token to see free times and add events, coming back to the admin page", () => {
    const u = new URL(consentUrl("state123"));
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(u.searchParams.get("redirect_uri")).toBe("https://rankwithross.com.au/dash/admin/calendar");
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("prompt")).toBe("consent");
    expect(u.searchParams.get("state")).toBe("state123");
    expect(u.searchParams.get("scope")?.split(" ")).toEqual(["openid", "email", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.freebusy"]);
  });

  it("saves the refresh token and the Google address it belongs to", async () => {
    h.link = null;
    expect(await connectCalendar("code-from-google")).toBe("ross@gmail.test");
    expect(h.link).toMatchObject({ id: "booking", email: "ross@gmail.test", refreshToken: "rt-new" });
  });
});

// The calendar alone, in a frame under the video on the niche pages (Ross, 17 Nov 2026: "put the actual booking calender
// here instead of the button that takes them to the calendar").
describe("the calendar inside a niche page (/book?embed=1)", () => {
  const call = (url: string) => loader({ request: new Request(url), params: {}, context: {} } as unknown as LoaderFunctionArgs) as Promise<Response>;

  it("is the same calendar without the page around it, its own pixel or its own cookie notice", async () => {
    const res = await call("https://geo.test/book?for=mortgage-brokers&utm_medium=vsl&utm_campaign=mortgage-brokers&embed=1");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain('<html lang="en" data-embed>');
    expect(html).toContain('<body data-for="mortgage-brokers">');
    expect(html).toContain('<script type="application/json" id="slots">');
    expect(html).toContain("[data-embed] .top,[data-embed] .book-tx,[data-embed] .intro,[data-embed] .foot{display:none!important}");
    // the niche page around it has the pixel and the cookie notice; the calendar tells Meta through that page's pixel
    expect(html).not.toContain(readFileSync(join(ROOT, "design", "overview", "pixel-head.js"), "utf8").trim());
    expect(html).not.toContain(readFileSync(join(ROOT, "design", "overview", "parts", "47-cookies.js"), "utf8").trim());
    expect(html).toContain("try { if (!f && window.parent !== window) f = window.parent.fbq; }");
    // it tells the page around it how tall it is, and counts for the ad chart once the calendar is on screen
    expect(html).toContain("window.parent.postMessage({ bookHeight: Math.ceil(main.getBoundingClientRect().height) }, location.origin);");
    expect(html).toContain("io.observe(cal);");
    // the Shopify store page's calendar keeps the two questions
    const store = await (await call("https://geo.test/book?utm_medium=vsl&utm_campaign=pool-spa-sauna-stores&embed=1")).text();
    expect(store).toContain('<html lang="en" data-embed>');
    expect(store).toContain("<body>\n");
    expect(store).toContain("Do you have a Shopify brand?");
  });

  it("is the normal page without embed=1, and only this site may show /book in a frame", async () => {
    for (const url of ["https://geo.test/book", "https://geo.test/book?embed=1"]) {
      expect((await call(url)).headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    }
    const html = await (await call("https://geo.test/book?embed=0")).text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain(readFileSync(join(ROOT, "design", "overview", "pixel-head.js"), "utf8").trim());
  });
});

// The niche pages for Ross's video ads (Ross, 17 Nov 2026: rankwithross.com.au/for/<niche>): their calendar is
// /book?for=<slug>&embed=1 (no-JavaScript visitors get a button to /book?for=<slug>). Brokers, installers, agents and tradies aren't online stores, so they skip the store questions.
describe("booking from a niche page", () => {
  const page = (url: string) => loader({ request: new Request(url), params: {}, context: {} } as unknown as LoaderFunctionArgs) as Promise<Response>;
  const broker = { start: "2026-11-04T01:00:00.000Z", name: "Sam Lee", email: "sam@leefinance.com.au", store: "leefinance.com.au", niche: "mortgage-brokers" };

  it("drops the store questions and talks about a business, only for the local niche pages", async () => {
    const html = await (await page("https://geo.test/book?for=mortgage-brokers&utm_medium=vsl")).text();
    expect(html).toContain('<body data-for="mortgage-brokers">');
    expect(html).toContain("We’ll chat about your business and see if Rank with Ross is a good fit.");
    expect(html).not.toContain("chat about your store");
    expect(html).toContain('<span class="f-l">Your website</span>');
    expect(html).toContain('placeholder="yourbusiness.com.au"');
    // plain "$" like the niche pages (Ross, 17 Nov 2026)
    expect(html).toContain(">$397 a month, and we do the work</li>");
    expect(html).not.toContain("A$397");
    // the page's script skips the questions and sends the slug with the booking
    expect(html).toContain("var niche = document.body.getAttribute('data-for') || '';");
    expect(html).toContain("withAd(niche ? { start: chosen, for: niche }");
    // the Shopify store page and unknown slugs get the normal page with the questions
    for (const slug of ["pool-spa-sauna-stores", "nope", "%22%3E%3Cscript%3E"]) {
      const normal = await (await page(`https://geo.test/book?for=${slug}`)).text();
      expect(normal).toContain("<body>\n");
      expect(normal).toContain("We’ll chat about your store and see");
      expect(normal).toContain(">A$397 a month, and we do the work</li>");
    }
  });

  it("books a broker without the store questions, and tells Ross which page they came from", async () => {
    const ad = { utmSource: "facebook", utmMedium: "paid", utmCampaign: "niche test", utmContent: "brokers", utmTerm: null, fbclid: true, referrer: null };
    const out = await bookCall({ ...broker, ip: "203.0.113.90", ad }, NOW);
    expect(out).toEqual({ status: 200, result: { ok: true, start: broker.start, email: "sam@leefinance.com.au" } });
    expect(String(h.events[0].body.description)).toContain(
      "Website: leefinance.com.au\nBusiness: Mortgage broker\nFrom the page: https://rankwithross.com.au/for/mortgage-brokers",
    );
    expect(String(h.events[0].body.description)).not.toContain("Shopify");
    expect(h.calls[0]).toMatchObject({ store: "leefinance.com.au", sales: "Mortgage broker page", utmContent: "brokers" });
    expect(h.counted).toEqual([expect.objectContaining({ kind: "booked", shopify: null, sales: null, utmContent: "brokers" })]);
    const html = String(h.emails[0][2]);
    expect(html).toContain("<b>Website:</b> leefinance.com.au<br><b>Business:</b> Mortgage broker<br><b>From the page:</b> https://rankwithross.com.au/for/mortgage-brokers");
  });

  it("still asks the questions for the Shopify store page or a slug that isn't a page", async () => {
    for (const niche of ["pool-spa-sauna-stores", "plumbers", undefined]) {
      const out = await bookCall({ ...broker, niche, ip: "203.0.113.91" }, NOW);
      expect(out.result).toMatchObject({ ok: false, error: expect.stringContaining("two questions") });
    }
    expect((await bookCall({ ...broker, store: "lee finance", ip: "203.0.113.92" }, NOW)).result).toMatchObject({ ok: false, error: "Please enter your website, like yourbusiness.com.au." });
    expect(h.events).toHaveLength(0);
  });

  it("takes the slug from the form", async () => {
    const body = new URLSearchParams({ start: openSlots(new Date(), [])[0], name: "Sam Lee", email: "sam@leefinance.com.au", store: "leefinance.com.au", for: "solar-installers" });
    const res = await action({ request: new Request("https://geo.test/book", { method: "POST", body, headers: { Origin: "https://geo.test", "Content-Type": "application/x-www-form-urlencoded" } }), params: {}, context: {} } as unknown as ActionFunctionArgs);
    expect(await (res as Response).json()).toMatchObject({ ok: true });
    expect(String(h.events[0].body.description)).toContain("Business: Solar and battery installer");
  });

  it("tells Ross the time where they are too", () => {
    // 10:00 am in Perth on Monday 7 December is 1:00 pm in Sydney (summer time)
    expect(theirTime("2026-12-07T02:00:00.000Z", "Australia/Sydney")).toBe("1:00 pm in Sydney");
    expect(theirTime("2026-12-07T02:00:00.000Z", "America/New_York")).toBe("Sunday 6 December, 9:00 pm in New York");
    expect(theirTime("2026-12-07T02:00:00.000Z", "Australia/Perth")).toBeNull(); // same as Ross's
    expect(theirTime("2026-12-07T02:00:00.000Z", "Asia/Singapore")).toBeNull(); // the same clock
    for (const bad of ["", null, "Not/AZone", "<script>", "UTC"]) expect(theirTime("2026-12-07T02:00:00.000Z", bad)).toBeNull();
  });

  it("puts the call's day and time first, with their time, in Ross's email", async () => {
    const start = openSlots(NOW, [])[0]; // Tuesday 3 November, 12:00 pm in Perth
    expect((await bookCall({ ...broker, start, tz: "Australia/Brisbane", ip: "203.0.113.93" }, NOW)).status).toBe(200);
    const [, subject, html] = h.emails[0] as [string[], string, string];
    expect(subject).toBe("Tue 3 Nov, 12:00 pm: call booked with Sam Lee");
    expect(html).toContain(">Tuesday 3 November, 12:00 pm</p>");
    expect(html).toContain("Your time (Perth). For them it's 2:00 pm in Brisbane.");
  });

  it("brings their phone and map result into the email when they booked from the free map check (Ross, 6 Dec 2026)", async () => {
    h.maps.cmxbo04ug001vo83bxc0wrguw = {
      id: "cmxbo04ug001vo83bxc0wrguw",
      phone: "0499 101 385",
      query: "Dial Up Plumbing",
      business: "Dial Up Plumbing Sydney",
      status: "done",
      points: Array.from({ length: 49 }, (_, i) => (i < 5 ? 2 : 0)),
      rivals: [],
      lat: -33.87,
      lng: 151.21,
      finishedAt: new Date(),
    };
    const ad = { utmSource: "facebook", utmMedium: "form", utmCampaign: "trial", utmContent: null, utmTerm: null, fbclid: false, referrer: null };
    const out = await bookCall({ ...broker, niche: "business", map: "cmxbo04ug001vo83bxc0wrguw", ip: "203.0.113.94", ad }, NOW);
    expect(out.status).toBe(200);
    const description = String(h.events[0].body.description);
    expect(description).toContain("Phone: 0499 101 385\nFree map check: Dial Up Plumbing Sydney, top 3 in 5 of 49 spots\nTheir map: https://rankwithross.com.au/visibility?r=cmxbo04ug001vo83bxc0wrguw");
    expect(description).not.toContain("From the page"); // they came from the map, not the /for/business page
    expect(h.calls[0]).toMatchObject({ sales: "Map check" });
    const html = String(h.emails[0][2]);
    expect(html).toContain("<b>Phone:</b> 0499 101 385");
    expect(html).toContain("<b>Free map check:</b> Dial Up Plumbing Sydney, top 3 in 5 of 49 spots");
    // a map id that isn't ours, or isn't an id, is left out
    for (const map of ["cnotarealidatall0000000000", "../etc", "x"]) {
      h.events = [];
      h.emails = [];
      await bookCall({ ...broker, niche: "business", map, start: openSlots(NOW, [])[1], ip: `203.0.113.${map.length}` }, NOW);
      expect(String(h.events[0].body.description)).toContain("From the page: https://rankwithross.com.au/for/business");
      expect(String(h.emails[0][2])).not.toContain("Phone:");
    }
  });

  it("books a tradie from the free scan with no website, and marks their scan as booked", async () => {
    h.events = [];
    h.emails = [];
    h.calls = [];
    h.scansBooked = [];
    h.maps.cmxfreescan0000000000000a = {
      id: "cmxfreescan0000000000000a",
      phone: "+61400123456",
      query: "Sams Plumbing",
      business: "Sams Plumbing",
      status: "done",
      points: Array.from({ length: 49 }, (_, i) => (i < 7 ? 2 : 0)),
      rivals: [],
      lat: -31.74,
      lng: 115.77,
      finishedAt: new Date(),
      freeScan: { score: 58 },
    };
    const out = await bookCall({ ...broker, store: "", niche: "business", map: "cmxfreescan0000000000000a", ip: "203.0.113.95" }, NOW);
    expect(out.status).toBe(200);
    const description = String(h.events[0].body.description);
    expect(description).toContain("Website: none given");
    expect(description).toContain("Free scan: Sams Plumbing, free scan 58/100, top 3 in 7 of 49 spots");
    expect(h.calls[0]).toMatchObject({ store: "Sams Plumbing", sales: "Free scan" });
    expect(h.scansBooked).toEqual([{ heatmapId: "cmxfreescan0000000000000a", bookedAt: NOW }]); // the where (bookedAt: null) is overwritten by the data here
    // Without a map of ours, a website is still needed.
    const none = await bookCall({ ...broker, store: "", niche: "business", start: openSlots(NOW, [])[2], ip: "203.0.113.96" }, NOW);
    expect(none.status).toBe(400);
  });

  it("sends the map's id and their time zone from the pages", () => {
    const book = readFileSync(join(ROOT, "app/home/book.html"), "utf8");
    expect(book).toContain("if (tz) body.set('tz', tz);");
    expect(book).toContain("if (mapId) body.set('map', mapId.slice(0, 40));");
    const vis = readFileSync(join(ROOT, "app/home/visibility.html"), "utf8");
    expect(vis).toContain("if (mapId) to.set('map', mapId);");
    expect(vis).toContain("bookLink(c.id);");
  });
});

// A Sydney lead got Google's invite, which gives the time in Ross's Perth time (10 am, "GMT+8"), while Outlook showed
// the same invite at 1 pm Sydney time, and joined 3 hours early (Ross, 7 Dec 2026). Now the person gets one time from
// us, in their own time zone, and Google sends nothing.
describe("the time the person who booked is told", () => {
  const MON = "2026-12-07T02:00:00.000Z"; // Monday 7 December, 10:00 am in Perth
  const lead = { start: MON, name: "Ben Harb", email: "ben@dialupplumbing.com.au", store: "dialupplumbing.com.au", niche: "business" };
  const FRI = new Date("2026-12-04T00:00:00Z"); // Friday 4 December, 8:00 am in Perth

  it("is one time, in their own time zone, named like the booking page names it", () => {
    // summer: Sydney, Melbourne and Hobart are on daylight saving, Brisbane isn't, Adelaide is half an hour behind Sydney
    expect(leadTime(MON, "Australia/Sydney")).toBe("Monday 7 December, 1:00 pm Sydney time");
    expect(leadTime(MON, "Australia/Melbourne")).toBe("Monday 7 December, 1:00 pm Melbourne time");
    expect(leadTime(MON, "Australia/Hobart")).toBe("Monday 7 December, 1:00 pm Hobart time");
    expect(leadTime(MON, "Australia/Brisbane")).toBe("Monday 7 December, 12:00 pm Brisbane time");
    expect(leadTime(MON, "Australia/Adelaide")).toBe("Monday 7 December, 12:30 pm Adelaide time");
    expect(leadTime(MON, "Australia/Darwin")).toBe("Monday 7 December, 11:30 am Darwin time");
    expect(leadTime(MON, "Australia/Perth")).toBe("Monday 7 December, 10:00 am Perth time");
    expect(leadTime(MON, "Pacific/Auckland")).toBe("Monday 7 December, 3:00 pm Auckland time");
    expect(leadTime(MON, "America/Los_Angeles")).toBe("Sunday 6 December, 6:00 pm Los Angeles time");
    expect(leadTime(MON, "Australia/Sydney", true)).toBe("Mon 7 Dec, 1:00 pm Sydney time");
    // winter (no daylight saving): 10:00 am in Perth on Monday 7 June 2027
    const JUNE = "2027-06-07T02:00:00.000Z";
    expect(leadTime(JUNE, "Australia/Sydney")).toBe("Monday 7 June, 12:00 pm Sydney time");
    expect(leadTime(JUNE, "Australia/Melbourne")).toBe("Monday 7 June, 12:00 pm Melbourne time");
    expect(leadTime(JUNE, "Australia/Brisbane")).toBe("Monday 7 June, 12:00 pm Brisbane time");
    expect(leadTime(JUNE, "Australia/Adelaide")).toBe("Monday 7 June, 11:30 am Adelaide time");
    expect(leadTime(JUNE, "Australia/Perth")).toBe("Monday 7 June, 10:00 am Perth time");
    // the week the clocks go back (Sunday 4 April 2027): 10:00 am Perth is 1 pm in Sydney on Friday, 12 pm on Monday
    expect(leadTime("2027-04-02T02:00:00.000Z", "Australia/Sydney")).toBe("Friday 2 April, 1:00 pm Sydney time");
    expect(leadTime("2027-04-05T02:00:00.000Z", "Australia/Sydney")).toBe("Monday 5 April, 12:00 pm Sydney time");
    // no time zone, or not a real one: Ross's Perth time, still named
    for (const bad of ["", null, undefined, "Not/AZone", "<script>", "UTC"]) {
      expect(leadZone(bad)).toBe("Australia/Perth");
      expect(leadTime(MON, bad)).toBe("Monday 7 December, 10:00 am Perth time");
    }
  });

  it("is emailed to them from Ross, with the Meet link and a calendar file, and Google sends no invite", async () => {
    const out = await bookCall({ ...lead, tz: "Australia/Sydney", ip: "203.0.113.120" }, FRI);
    expect(out.status).toBe(200);
    expect(h.events[0].url).toContain("sendUpdates=none");
    expect(h.leads).toHaveLength(1);
    const m = h.leads[0];
    expect(m.to).toEqual(["ben@dialupplumbing.com.au"]);
    expect(m.from).toBe("Rank with Ross <ross@rankwithross.com.au>"); // a reply reaches Ross
    expect(m.subject).toBe("Your call with Ross: Mon 7 Dec, 1:00 pm Sydney time");
    expect(m.html).toContain("You’re booked, Ben!");
    expect(m.html).toContain(">Monday 7 December</p>");
    expect(m.html).toContain(">1:00 pm Sydney time</p>");
    expect(m.html).toContain('href="https://meet.google.com/abc-defg-hij"');
    expect(m.text).toContain("Your free 15 minute call with Ross is on Monday 7 December, 1:00 pm Sydney time.");
    // only ever their own time: never Ross's Perth time, and no other clock
    for (const body of [m.subject, m.html, m.text!]) {
      expect(body).not.toMatch(/Perth|GMT|AWST|10:00|10 am/);
      expect(body.match(/\d{1,2}:\d{2} [ap]m/g)?.every((t) => t === "1:00 pm")).toBe(true);
    }
    expect(m.html).not.toContain("—");
    // the calendar file is in UTC, so their calendar app shows it in their own time (1 pm in Sydney)
    expect(m.attachments?.map((a) => a.filename)).toEqual(["call-with-ross.ics"]);
    const ics = m.attachments![0].content.toString();
    expect(ics).toContain("DTSTART:20261207T020000Z\r\nDTEND:20261207T021500Z\r\n");
    expect(ics).toContain("LOCATION:https://meet.google.com/abc-defg-hij");
    // Ross's own email keeps his Perth time first, with theirs, and says what they were sent
    const [, subject, html] = h.emails[0] as [string[], string, string];
    expect(subject).toBe("Mon 7 Dec, 10:00 am: call booked with Ben Harb");
    expect(html).toContain("Your time (Perth). For them it's 1:00 pm in Sydney.");
    expect(html).toContain("We emailed them the time as Monday 7 December, 1:00 pm Sydney time, with the Meet link.");
  });

  it("gives Melbourne, Brisbane, Adelaide and Perth leads their own time too", async () => {
    // the same call, 10:00 am Perth on Monday 7 December, booked from four places
    const want: [string, string][] = [
      ["Australia/Melbourne", "1:00 pm Melbourne time"],
      ["Australia/Brisbane", "12:00 pm Brisbane time"],
      ["Australia/Adelaide", "12:30 pm Adelaide time"],
      ["Australia/Perth", "10:00 am Perth time"],
    ];
    for (const [i, [tz]] of want.entries()) expect((await bookCall({ ...lead, tz, ip: `203.0.113.${130 + i}` }, FRI)).status).toBe(200);
    expect(h.leads.map((m) => m.subject)).toEqual(want.map(([, time]) => `Your call with Ross: Mon 7 Dec, ${time}`));
    for (const [i, [, time]] of want.entries()) expect(h.leads[i].html).toContain(`>${time}</p>`);
  });

  it("tells Ross when the email to them failed, and falls back to Google's invite when email isn't set up", async () => {
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    h.emailFails = true;
    expect((await bookCall({ ...lead, tz: "Australia/Sydney", ip: "203.0.113.140" }, FRI)).status).toBe(200); // still booked
    expect(String(h.emails[0][2])).toContain("Our email to them failed. Please send them the time (Monday 7 December, 1:00 pm Sydney time) and the Meet link.");
    h.events = [];
    h.emails = [];
    vi.mocked(email.emailConfigured).mockReturnValueOnce(false);
    expect((await bookCall({ ...lead, start: "2026-12-08T02:00:00.000Z", tz: "Australia/Sydney", ip: "203.0.113.141" }, FRI)).status).toBe(200);
    expect(h.events[0].url).toContain("sendUpdates=all");
  });

  it("keeps their name safe in the email and works without a Meet link", () => {
    const m = callEmail({ name: "<b>Ben</b> Harb", start: MON, end: "2026-12-07T02:15:00.000Z", tz: "Australia/Sydney", meet: null, now: FRI });
    expect(m.html).toContain("You’re booked, &lt;b&gt;Ben&lt;/b&gt;!");
    expect(m.html).toContain("Ross will email you the Google Meet link before the call.");
    const ics = callIcs({ start: MON, end: "2026-12-07T02:15:00.000Z", meet: null, uid: "bad uid\r\nX:1", now: FRI });
    expect(ics).toMatch(/UID:[0-9a-f-]{36}@rankwithross\.com\.au\r\n/);
    expect(ics).not.toContain("LOCATION");
  });
});
