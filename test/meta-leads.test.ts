// Leads from the forms in Ross's Facebook and Instagram ads, emailed to him (Ross, 7 Dec 2026): reading Meta's webhook,
// checking its signature, one email per lead, the email itself, and what happens when Meta won't show the answers.
// The database, Meta and the email sender are stand-ins: no network, no database.

import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.GEO_ALERT_EMAIL = "ross@geo.test";
  process.env.RESEND_API_KEY = "re_test";
  process.env.GEO_EMAIL_FROM = "Rank with Ross <ross@geo.test>";
  process.env.META_APP_SECRET = "app-secret";
  process.env.META_VERIFY_TOKEN = "verify-me";
  process.env.META_LEADS_TOKEN = "page-token";
  return {
    jobs: new Map<string, { status: string }>(),
    queued: [] as { type: string; payload: Record<string, unknown>; opts: Record<string, unknown> }[],
    handlers: new Map<string, (job: Record<string, unknown>) => Promise<void>>(),
    emails: [] as { to: string[]; subject: string; html: string; key?: string }[],
    graph: null as unknown as (url: string) => { status: number; body: unknown },
    urls: [] as string[],
  };
});

vi.mock("../app/db.server", () => ({
  default: {
    job: {
      findUnique: vi.fn(async ({ where }: { where: { dedupeKey: string } }) => (h.jobs.has(where.dedupeKey) ? { id: "j" } : null)),
    },
  },
}));
vi.mock("../app/lib/jobs.server", () => ({
  MAX_ATTEMPTS: 4,
  registerJob: (type: string, fn: (job: Record<string, unknown>) => Promise<void>) => h.handlers.set(type, fn),
  enqueue: vi.fn(async (type: string, payload: Record<string, unknown>, opts: { dedupeKey?: string } = {}) => {
    if (opts.dedupeKey) h.jobs.set(opts.dedupeKey, { status: "queued" });
    h.queued.push({ type, payload, opts });
    return { id: "job" };
  }),
}));
vi.mock("../app/lib/email.server", () => ({
  emailConfigured: () => true,
  sendEmail: vi.fn(async (to: string[], subject: string, html: string, _shop?: string, key?: string) => {
    h.emails.push({ to, subject, html, key });
  }),
}));

import { answers, contact, isTestLead, leadEmail, leadEvents, phoneForReading, phoneToDial } from "../app/lib/meta-leads";
import { queueLeads, signedByMeta } from "../app/lib/meta-leads.server";
import { action, loader } from "../app/routes/webhooks.meta-leads";

const webhook = (leadId = "1234567890", formId = "1624576265550662") => ({
  object: "page",
  entry: [
    {
      id: "880174471842892",
      time: 1796616900,
      changes: [
        {
          field: "leadgen",
          value: { ad_id: "120253541144570001", form_id: formId, leadgen_id: leadId, created_time: 1796616900, page_id: "880174471842892", adgroup_id: "1" },
        },
      ],
    },
  ],
});

const sign = (raw: string, secret = "app-secret") => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");

const LEAD = {
  created_time: "2026-12-07T04:30:00+0000",
  form_id: "1624576265550662",
  ad_id: "120253541144570001",
  ad_name: "v15",
  adset_name: "3 - everyone promises, I show",
  campaign_name: "RWR - free trial - ABO",
  is_organic: false,
  field_data: [
    { name: "do_you_have_a_google_business_profile?", values: ["yes"] },
    { name: "full_name", values: ["Ben Harb"] },
    { name: "phone_number", values: ["+61412345678"] },
    { name: "email", values: ["ben@example.com"] },
    { name: "company_name", values: ["Dial Up Plumbing"] },
  ],
};
const FORM = {
  name: "RWR free trial screening form",
  questions: [
    { key: "do_you_have_a_google_business_profile?", label: "Do you have a Google Business Profile?", type: "CUSTOM", options: [{ key: "yes", value: "Yes" }] },
    { key: "full_name", type: "FULL_NAME" },
  ],
};

async function post(body: unknown, signature?: string) {
  const raw = JSON.stringify(body);
  const request = new Request("https://rankwithross.com.au/webhooks/meta-leads", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature ?? sign(raw) },
    body: raw,
  });
  return action({ request, params: {}, context: {} } as never);
}

beforeEach(() => {
  h.jobs.clear();
  h.queued.length = 0;
  h.emails.length = 0;
  h.urls.length = 0;
  h.graph = (url) => ({ status: 200, body: url.includes("/1624576265550662?") ? FORM : LEAD });
  vi.stubGlobal("fetch", async (url: string) => {
    h.urls.push(url);
    const r = h.graph(url);
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
});

describe("Meta's webhook", () => {
  it("answers Meta's check with the challenge only when the verify token matches", async () => {
    const ask = (token: string) =>
      loader({ request: new Request(`https://rankwithross.com.au/webhooks/meta-leads?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=abc123`), params: {}, context: {} } as never);
    const good = await ask("verify-me");
    expect(good.status).toBe(200);
    expect(await good.text()).toBe("abc123");
    expect((await ask("wrong")).status).toBe(404);
  });

  it("reads each new lead's ids from Meta's message and nothing else", () => {
    expect(leadEvents(webhook())).toEqual([
      { leadgenId: "1234567890", pageId: "880174471842892", formId: "1624576265550662", adId: "120253541144570001", createdTime: 1796616900 },
    ]);
    expect(leadEvents({ object: "page", entry: [{ changes: [{ field: "feed", value: { leadgen_id: "1" } }] }] })).toEqual([]);
    expect(leadEvents({ object: "user", entry: [] })).toEqual([]);
    expect(leadEvents(null)).toEqual([]);
    expect(leadEvents({ object: "page", entry: [{ changes: [{ field: "leadgen", value: { leadgen_id: "1; drop" } }] }] })).toEqual([]);
  });

  it("only trusts messages signed with the app secret", async () => {
    const raw = JSON.stringify(webhook());
    expect(signedByMeta(raw, sign(raw))).toBe(true);
    expect(signedByMeta(raw, sign(raw, "someone-else"))).toBe(false);
    expect(signedByMeta(raw, null)).toBe(false);
    expect(signedByMeta(raw, "sha256=zz")).toBe(false);
    expect((await post(webhook(), sign("{}"))).status).toBe(401);
    expect(h.queued).toHaveLength(0);
  });

  it("queues one email per lead, even when Meta sends the same lead twice", async () => {
    expect((await post(webhook())).status).toBe(200);
    expect((await post(webhook())).status).toBe(200);
    expect(h.queued).toHaveLength(1);
    expect(h.queued[0]).toMatchObject({ type: "metalead.notice", payload: { leadgenId: "1234567890" }, opts: { dedupeKey: "meta-lead:1234567890" } });
    // The job keeps ids only, never the person's answers.
    expect(Object.keys(h.queued[0].payload).sort()).toEqual(["adId", "createdTime", "formId", "leadgenId", "pageId"]);
    expect(await queueLeads(leadEvents(webhook("999")))).toBe(1);
  });
});

describe("Ross's email", () => {
  const run = (attempts = 1) => h.handlers.get("metalead.notice")!({ id: "j", attempts, payload: leadEvents(webhook())[0] });

  it("puts the name and business in the subject and a tap-to-call button at the top", async () => {
    await run();
    expect(h.emails).toHaveLength(1);
    const e = h.emails[0];
    expect(e.to).toEqual(["ross@geo.test"]);
    expect(e.subject).toBe("New lead: Ben Harb, Dial Up Plumbing");
    expect(e.key).toBe("meta-lead:1234567890");
    expect(e.html).toContain('href="tel:+61412345678"');
    expect(e.html).toContain("Call Ben: 0412 345 678");
    expect(e.html).toContain('href="sms:+61412345678"');
    expect(e.html.indexOf("tel:")).toBeLessThan(e.html.indexOf("<table"));
    // The question as shown on the form, and the words they tapped.
    expect(e.html).toContain("Do you have a Google Business Profile?");
    expect(e.html).toMatch(/Google Business Profile\?<\/td><td[^>]*>Yes</);
    expect(e.html).toContain('href="mailto:ben@example.com"');
    expect(e.html).toContain("“v15”");
    expect(e.html).toContain("RWR - free trial - ABO");
    expect(e.html).toContain("“RWR free trial screening form”");
    expect(e.html).toContain("Mon, 7 Dec, 12:30 pm, Perth time");
    expect(e.html).not.toContain("—");
    expect(h.urls[0]).toContain("/1234567890?fields=");
    expect(h.urls[0]).toContain("access_token=page-token");
  });

  it("still emails, without the ad's names, when the key can't see the ad account", async () => {
    h.graph = (url) =>
      url.includes("/1624576265550662?")
        ? { status: 200, body: FORM }
        : url.includes("ad_name")
          ? { status: 400, body: { error: { code: 100, message: "Tried accessing nonexisting field (ad_name)" } } }
          : { status: 200, body: { ...LEAD, ad_name: undefined, adset_name: undefined, campaign_name: undefined } };
    await run();
    expect(h.emails[0].subject).toBe("New lead: Ben Harb, Dial Up Plumbing");
    expect(h.emails[0].html).toContain("ad 120253541144570001");
  });

  it("still tells Ross about the lead when Meta refuses our key", async () => {
    h.graph = () => ({ status: 400, body: { error: { code: 190, message: "Error validating access token: Session has expired" } } });
    await run();
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0].subject).toBe("New lead from your ad form (open Meta to see it)");
    expect(h.emails[0].html).toContain("The key may need renewing");
    expect(h.emails[0].html).toContain("business.facebook.com/latest/leads_center");
  });

  it("tries again when Meta is down, and on the last try emails Ross anyway", async () => {
    h.graph = () => ({ status: 500, body: { error: { code: 2, message: "Service temporarily unavailable" } } });
    await expect(run(1)).rejects.toThrow(/Meta 500/);
    expect(h.emails).toHaveLength(0);
    await run(4);
    expect(h.emails).toHaveLength(1);
    expect(h.emails[0].html).toContain("Meta didn&#39;t answer");
    expect(h.emails[0].html).toContain("form 1624576265550662");
    expect(h.emails[0].html).not.toContain("form form");
  });

  it("marks Meta's test leads as tests", () => {
    const lead = { field_data: [{ name: "full_name", values: ["<test lead: dummy data for full_name>"] }] };
    expect(isTestLead(lead)).toBe(true);
    expect(isTestLead(LEAD)).toBe(false);
    const { subject, html } = leadEmail({ event: leadEvents(webhook())[0], lead, form: null });
    expect(subject).toMatch(/^Test lead: /);
    expect(html).toContain("not a real person");
  });

  it("says so when a lead has no phone number", () => {
    const lead = { field_data: [{ name: "full_name", values: ["Sam"] }, { name: "company_name", values: ["Sam's Decks"] }] };
    const { subject, html } = leadEmail({ event: leadEvents(webhook())[0], lead, form: null });
    expect(subject).toBe("New lead: Sam, Sam's Decks");
    expect(html).toContain("No phone number in this lead.");
    expect(html).not.toContain("tel:");
  });
});

describe("helpers", () => {
  it("writes Australian numbers the way people read and dial them", () => {
    expect(phoneForReading("+61412345678")).toBe("0412 345 678");
    expect(phoneForReading("0412345678")).toBe("0412 345 678");
    expect(phoneForReading("+61289996125")).toBe("(02) 8999 6125");
    expect(phoneForReading("+6421555777")).toBe("+6421555777");
    expect(phoneToDial("0412 345 678")).toBe("+61412345678");
    expect(phoneToDial("(02) 8999 6125")).toBe("+61289996125");
    expect(phoneToDial("+61412345678")).toBe("+61412345678");
  });

  it("finds the name from first and last name questions too", () => {
    expect(contact({ field_data: [{ name: "first_name", values: ["Ben"] }, { name: "last_name", values: ["Harb"] }] })).toMatchObject({
      name: "Ben Harb",
      firstName: "Ben",
    });
  });

  it("labels a question the form didn't describe from its key", () => {
    expect(answers({ field_data: [{ name: "how_many_customers?", values: ["150+"] }] }, null)).toEqual([
      { key: "how_many_customers?", label: "How many customers", value: "150+" },
    ]);
  });
});
