// The free Tradie Growth Score at rankwithross.com.au/free-scan (Ross's brief, 13 Dec 2026): the rules with no database
// or network in them (app/lib/free-scan.ts). The mobile number, what we read from Google and the website, the score and
// every line of it, and what the page may see.

import { describe, expect, it } from "vitest";
import {
  SCORE_VERSION,
  cleanMobile,
  median,
  parseProfileFacts,
  partsOf,
  pillarLine,
  publicScan,
  readSite,
  scoreScan,
  showMobile,
  suburbOf,
  verdictFor,
  type AiAnswer,
  type MapRow,
  type ScanParts,
  type ScanRow,
} from "../app/lib/free-scan";

describe("the mobile number", () => {
  it("takes Australian mobiles however they're typed", () => {
    for (const typed of ["0400 123 456", "0400123456", "+61 400 123 456", "+61400123456", "61400123456", "400 123 456", "(0400) 123-456", "0400.123.456"]) {
      expect(cleanMobile(typed)).toBe("+61400123456");
    }
  });
  it("refuses landlines, other countries and junk", () => {
    for (const typed of ["08 9123 4567", "(02) 9123 4567", "+64 21 123 4567", "+1 415 555 0100", "0400 123 45", "0400 123 4567", "hello", "", null, undefined, "04001234567890"]) {
      expect(cleanMobile(typed)).toBeNull();
    }
  });
  it("shows it the way people write it", () => {
    expect(showMobile("+61400123456")).toBe("0400 123 456");
    expect(showMobile("weird")).toBe("weird");
  });
});

describe("reading Google and the website", () => {
  it("finds the suburb in a Google address", () => {
    expect(suburbOf("Apt 802/237 Adelaide Terrace, East Perth WA 6000")).toBe("East Perth");
    expect(suburbOf("12 Smith St, Mount Lawley WA 6050, Australia")).toBe("Mount Lawley");
    expect(suburbOf("Earlwood NSW")).toBe("Earlwood");
    expect(suburbOf("Perth")).toBeNull();
    expect(suburbOf(null)).toBeNull();
  });

  it("reads what a home page offers a customer on a phone", () => {
    const good = `<html><head><meta name="viewport" content="width=device-width"></head><body>
      <a href="tel:0400123456">0400 123 456</a> <a href="/contact-us">Contact</a></body></html>`;
    expect(readSite(good)).toEqual({ phoneReady: true, tapToCall: true, enquiry: true });
    const form = `<form action="/send"><input type="text" name="n"><textarea name="m"></textarea></form>`;
    expect(readSite(form)).toEqual({ phoneReady: false, tapToCall: false, enquiry: true });
    expect(readSite(`<a href="mailto:hi@x.com">Email us</a>`).enquiry).toBe(true);
    expect(readSite(`<a href="/quote">Get a quote</a>`).enquiry).toBe(true);
    expect(readSite(`<a href="/services">Our work</a><form><input type="search" name="q"></form>`).enquiry).toBe(false); // a search box isn't a way to ask
    expect(readSite(`<a href="tel:0400">Call now to book</a>`).enquiry).toBe(false); // a phone link is tap to call, not a form
  });

  it("reads the website, phone, stars and reviews from Google Maps' answer, and never Google's own links", () => {
    expect(
      parseProfileFacts({ place_results: { title: "A1", website: "https://a1solar.com.au/", phone: "0400 000 000", rating: 4.9, reviews: 143 } }),
    ).toEqual({ ok: true, website: "https://a1solar.com.au/", phone: "0400 000 000", rating: 4.9, reviews: 143 });
    expect(parseProfileFacts({ place_results: { website: "https://www.google.com/url?q=x", rating: 5, reviews: 3 } })).toMatchObject({ website: null });
    // A profile with no stars and no count has no reviews yet: a real 0.
    expect(parseProfileFacts({ place_results: { title: "New biz" } })).toMatchObject({ ok: true, reviews: 0, rating: null });
    // Stars but no count: we don't know the count.
    expect(parseProfileFacts({ place_results: { rating: 4.5 } })).toMatchObject({ reviews: null });
    expect(parseProfileFacts({ local_results: [] })).toEqual({ ok: false });
    expect(parseProfileFacts(null)).toEqual({ ok: false });
  });

  it("works out the middle number", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([10, 2, 4, 8])).toBe(6);
  });
});

// ---------- The score ----------

const ai = (named: boolean[], extra: Partial<AiAnswer> = {}): AiAnswer[] =>
  named.map((n, i) => ({ engine: "chatgpt", label: "ChatGPT", question: `q${i}`, answered: true, none: false, named: n, names: n ? ["Me"] : ["Rival"], ...extra }));

/** 49 spots: `top3` in the top 3, `mid` at 4 to 10, the rest not in the top 20. */
const ranks = (top3: number, mid: number, failed = 0) =>
  Array.from({ length: 49 }, (_, i) => (i < failed ? -1 : i < failed + top3 ? 2 : i < failed + top3 + mid ? 7 : 0));

const parts = (over: Partial<ScanParts> = {}): ScanParts => ({
  business: "Perth Solar Panel Cleaners",
  keyword: "solar panel cleaning",
  area: "East Perth",
  mapStatus: "done",
  ranks: ranks(20, 9),
  rating: 5,
  reviews: 39,
  website: { state: "ok", url: "https://www.perthsolarpanelcleaners.com/", phoneReady: true, tapToCall: true, enquiry: true },
  peers: { state: "ok", keyword: "solar panel cleaning", counts: [10, 20, 30, 40, 50, 60, 70] },
  ai: { state: "ok", keyword: "solar panel cleaning", place: "East Perth", answers: ai([true, true, false, true, false, false]) },
  answers: { missedCall: "yes", quoteFollowUp: "no" },
  ...over,
});

const pillar = (r: ReturnType<typeof scoreScan>, key: string) => r.pillars.find((p) => p.key === key)!;

describe("the score", () => {
  it("adds 4 parts of 25 and rounds once, at the end", () => {
    const r = scoreScan(parts());
    // site 5+5+5+5+0 = 20; Google 25 x 29/49; reviews 10 + 15 x 39/40; AI 25 x 3/6
    const exact = 20 + (25 * 29) / 49 + (10 + (15 * 39) / 40) + 12.5;
    expect(r.complete).toBe(true);
    expect(r.total).toBe(Math.round(exact));
    expect(r.version).toBe(SCORE_VERSION);
    expect(pillar(r, "google").points).toBeCloseTo((25 * 29) / 49, 6); // kept exact, not rounded per part
    expect(r.pillars.reduce((a, p) => a + p.max, 0)).toBe(100);
  });

  it("praises a strong score and only talks about leaks when a line lost points", () => {
    const perfect = scoreScan(
      parts({ ranks: ranks(49, 0), reviews: 80, ai: { state: "ok", keyword: "k", place: "p", answers: ai([true, true, true]) }, answers: { missedCall: "yes", quoteFollowUp: "yes" } }),
    );
    expect(perfect.total).toBe(100);
    expect(perfect.leaks).toBe(false);
    expect(perfect.next).toBeNull();
    expect(perfect.verdict).toBe("That’s a strong result. Nice work.");

    const weak = scoreScan(
      parts({
        ranks: ranks(0, 2),
        rating: 3.5,
        reviews: 4,
        website: { state: "ok", url: "https://x.com.au", phoneReady: false, tapToCall: false, enquiry: false },
        ai: { state: "ok", keyword: "k", place: "p", answers: ai([false, false, false, false]) },
        answers: { missedCall: "no", quoteFollowUp: "no" },
      }),
    );
    expect(weak.total).toBeLessThan(40);
    expect(weak.leaks).toBe(true);
    expect(weak.verdict).toBe("Your bucket may have a few leaks. Here’s where work could be slipping through.");
    // The biggest leak is the line that lost the most points: AI answers (all 25 lost, against 25 x 47/49 on the map).
    expect(weak.next?.label).toBe("Named in AI answers");
  });

  it("never scores a check we couldn't make as 0, and gives no total until every part is checked", () => {
    const r = scoreScan(parts({ mapStatus: "failed", ranks: ranks(0, 0, 49) }));
    expect(pillar(r, "google").complete).toBe(false);
    expect(pillar(r, "google").items[0].points).toBeNull();
    expect(r.total).toBeNull();
    expect(r.complete).toBe(false);
    expect(r.verdict).toBe("We couldn’t finish every check, so there’s no full score yet. Here’s what we found.");
    // The parts we did check still show their points.
    expect(pillar(r, "reviews").complete).toBe(true);
  });

  it("needs 37 of the 49 spots, and leaves out spots that didn't answer", () => {
    expect(pillar(scoreScan(parts({ ranks: ranks(10, 10, 13) })), "google").items[0].points).toBeNull();
    const twelve = pillar(scoreScan(parts({ ranks: ranks(10, 10, 12) })), "google");
    expect(twelve.items[0].points).toBeCloseTo((25 * 20) / 37, 6);
    expect(twelve.evidence.join(" ")).toContain("12 spots didn’t answer and don’t count.");
    // Today's limit: not checked, not 0.
    expect(pillar(scoreScan(parts({ mapStatus: "capped", ranks: Array(49).fill(null) })), "google").items[0]).toMatchObject({ points: null, have: "Not checked today" });
  });

  it("counts no website on the Google profile as a real 0, and a website we couldn't open as unknown", () => {
    const none = pillar(scoreScan(parts({ website: { state: "none" } })), "site");
    expect(none.items.slice(0, 3).map((i) => i.points)).toEqual([0, 0, 0]);
    expect(none.complete).toBe(true);
    expect(none.items[0].fix).toContain("Put your website on your Google profile");
    const failed = pillar(scoreScan(parts({ website: { state: "failed", url: "https://x.com.au" } })), "site");
    expect(failed.items.slice(0, 3).map((i) => i.points)).toEqual([null, null, null]);
    expect(failed.complete).toBe(false);
  });

  it("asks for the two answers it can't see, and says so when they're all that's missing", () => {
    const r = scoreScan(parts({ answers: {} }));
    const site = pillar(r, "site");
    expect(site.items.filter((i) => i.self).map((i) => i.points)).toEqual([null, null]);
    expect(r.total).toBeNull();
    expect(r.needsAnswers).toBe(true);
    expect(r.verdict).toBe("Answer the two quick questions below to see your full score.");
    // Another part missing too: the plain "couldn't finish" line.
    expect(scoreScan(parts({ answers: {}, mapStatus: "failed" })).needsAnswers).toBe(false);
  });

  it("scores no reviews as 0, and needs 5 nearby businesses to compare the count", () => {
    const zero = pillar(scoreScan(parts({ reviews: 0, rating: null })), "reviews");
    expect(zero.items.map((i) => i.points)).toEqual([0, 0]);
    expect(zero.complete).toBe(true);
    const few = pillar(scoreScan(parts({ peers: { state: "ok", keyword: "k", counts: [1, 2, 3, 4] } })), "reviews");
    expect(few.items[1].points).toBeNull();
    expect(few.items[0].points).toBe(10); // the stars still count
    const unread = pillar(scoreScan(parts({ peers: { state: "failed" } })), "reviews");
    expect(unread.complete).toBe(false);
    // More reviews than the middle business nearby: full marks, never more.
    expect(pillar(scoreScan(parts({ reviews: 500 })), "reviews").points).toBe(25);
    // Nobody nearby has reviews: full marks for the count.
    expect(pillar(scoreScan(parts({ reviews: 3, peers: { state: "ok", keyword: "k", counts: [0, 0, 0, 0, 0] } })), "reviews").items[1].points).toBe(15);
  });

  it("only counts AI answers that came back, and needs 3 of them", () => {
    const mixed = ai([true, false, false]).concat(ai([false], { answered: false }), ai([false], { none: true }));
    const p = pillar(scoreScan(parts({ ai: { state: "ok", keyword: "k", place: "p", answers: mixed } })), "ai");
    expect(p.items[0].points).toBeCloseTo(25 / 3, 6);
    expect(p.items[0].have).toBe("1 of 3 answers");
    expect(p.evidence.some((e) => e.includes("didn’t answer, so it doesn’t count"))).toBe(true);
    expect(p.evidence.some((e) => e.includes("Google showed no AI answer"))).toBe(true);
    const two = pillar(scoreScan(parts({ ai: { state: "ok", keyword: "k", place: "p", answers: ai([true, true]) } })), "ai");
    expect(two.items[0].points).toBeNull();
    expect(pillar(scoreScan(parts({ ai: { state: "failed", why: "x" } })), "ai").complete).toBe(false);
  });

  it("writes Ross's line per part", () => {
    const r = scoreScan(parts({ mapStatus: "failed" }));
    expect(pillarLine(pillar(r, "site"))).toBe("Website and follow-up: 20/25");
    expect(pillarLine(pillar(r, "google"))).toBe("Google Maps: not complete (top 10 on google maps unknown)");
  });

  it("never uses an em dash or a promise in what it says", () => {
    const all = [scoreScan(parts()), scoreScan(parts({ website: { state: "none" }, reviews: 0, rating: null, answers: { missedCall: "no", quoteFollowUp: "no" } }))]
      .flatMap((r) => [r.verdict, ...r.pillars.flatMap((p) => [p.title, p.question, ...p.evidence, ...p.items.flatMap((i) => [i.label, i.have, i.fix ?? ""])])])
      .join("\n");
    expect(all).not.toContain("—");
    expect(all).not.toMatch(/guarantee|we will rank|top 3 spot|#1/i);
  });

  it("chooses the verdict from the total", () => {
    expect(verdictFor(85, false)).toBe("That’s a strong result. Nice work.");
    expect(verdictFor(85, true)).toContain("a few small gaps");
    expect(verdictFor(60, true)).toContain("A good base");
    expect(verdictFor(30, false)).toBe("Here’s what we found.");
  });
});

// ---------- What the page sees ----------

const scanRow = (over: Partial<ScanRow> = {}): ScanRow => ({
  answers: { missedCall: "yes", quoteFollowUp: "yes" },
  profile: { ok: true, website: "https://x.com.au", phone: null, rating: 4.8, reviews: 12 },
  website: { state: "ok", url: "https://x.com.au/", phoneReady: true, tapToCall: true, enquiry: true },
  peers: { state: "ok", keyword: "plumber", counts: [5, 10, 20, 30, 40] },
  ai: { state: "ok", keyword: "plumber", place: "Joondalup", answers: ai([false, false, true]) },
  startedAt: new Date("2026-12-13T02:00:00Z"),
  finishedAt: new Date("2026-12-13T02:03:00Z"),
  bookedAt: null,
  ...over,
});
const mapRow = (over: Partial<MapRow> = {}): MapRow => ({
  id: "map123",
  firstName: "Sam",
  status: "done",
  keyword: "plumber",
  business: "Sam's Plumbing",
  address: "1 Main St, Joondalup WA 6027",
  suburb: null,
  category: "Plumber",
  rating: 4.7,
  reviews: 11,
  points: ranks(10, 10),
  done: 49,
  ...over,
});

describe("what the page sees", () => {
  it("shows the score only once the checks and the map are both done", () => {
    const done = publicScan(scanRow(), mapRow());
    expect(done.status).toBe("done");
    expect(done.result?.total).toBeTypeOf("number");
    expect(done.area).toBe("Joondalup");
    // The profile's own stars beat the map list's.
    expect(done.business).toMatchObject({ name: "Sam's Plumbing", rating: 4.8, reviews: 12 });

    const mapStillRunning = publicScan(scanRow(), mapRow({ status: "running", done: 30 }));
    expect(mapStillRunning.status).toBe("running");
    expect(mapStillRunning.result).toBeNull();
    expect(mapStillRunning.progress).toMatchObject({ google: "checking", spotsDone: 30, site: "done" });

    const checksRunning = publicScan(scanRow({ finishedAt: null, ai: null }), mapRow());
    expect(checksRunning.status).toBe("running");
    expect(checksRunning.progress.ai).toBe("checking");
  });

  it("says waiting before a business is picked, and capped on today's limit", () => {
    expect(publicScan(scanRow({ startedAt: null, finishedAt: null }), mapRow({ status: "pick", business: "Picked but no suburb" })).status).toBe("waiting");
    expect(publicScan(scanRow({ startedAt: null, finishedAt: null }), mapRow({ status: "nomatch", business: null })).status).toBe("waiting");
    expect(publicScan(scanRow({ startedAt: null, finishedAt: null }), mapRow({ status: "capped" })).status).toBe("capped");
  });

  it("marks a part it couldn't check as unavailable, never as done", () => {
    const v = publicScan(scanRow({ website: { state: "failed", url: null }, ai: { state: "failed", why: "x" } }), mapRow({ status: "failed" }));
    expect(v.progress).toMatchObject({ site: "unavailable", ai: "unavailable", google: "unavailable", reviews: "done" });
    expect(v.status).toBe("done");
    expect(v.result?.total).toBeNull();
  });

  it("never carries the mobile number, even from a full database row", () => {
    const v = publicScan({ ...scanRow(), mobile: "+61400123456", marketingOk: true } as ScanRow, { ...mapRow(), phone: "+61400123456" } as MapRow);
    const out = JSON.stringify(v);
    expect(out).not.toContain("+61400123456");
    expect(out).not.toContain("400123456");
    expect(out).not.toContain("marketing");
  });

  it("reads the saved map's places, filling the gaps with nulls", () => {
    const p = partsOf(scanRow(), mapRow({ points: [1, 2, 0, -1] }));
    expect(p.ranks).toHaveLength(49);
    expect(p.ranks.slice(0, 5)).toEqual([1, 2, 0, -1, null]);
  });
});
