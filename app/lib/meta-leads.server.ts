// Emails Ross every lead from the forms in his Facebook and Instagram ads (Ross, 7 Dec 2026), the moment Meta tells us.
// routes/webhooks.meta-leads.tsx checks Meta's signature and queues one "metalead.notice" job per lead (ids only, no
// answers are kept here); the job reads the lead and its form from Meta's Graph API and emails GEO_ALERT_EMAIL.
// If the answers can't be read (no key, an expired key, Meta down), the email still goes and says to look in Meta.
//
// Meta side (once): a Meta app with Webhooks (Page, field "leadgen", callback https://rankwithross.com.au/webhooks/meta-leads,
// verify token META_VERIFY_TOKEN), in Live mode, its secret in META_APP_SECRET, the Page subscribed to the app, and a
// Page access token that can read leads (leads_retrieval) in META_LEADS_TOKEN.

import { createHmac, timingSafeEqual } from "node:crypto";
import db from "../db.server";
import { env } from "./env.server";
import { emailConfigured, sendEmail } from "./email.server";
import { MAX_ATTEMPTS, enqueue, registerJob } from "./jobs.server";
import { leadEmail, type FormInfo, type LeadDetails, type LeadEvent } from "./meta-leads";

export const GRAPH = "https://graph.facebook.com/v25.0";
export const LEAD_JOB = "metalead.notice";

/** Is this message really from Meta? Meta signs the raw body with the app secret (X-Hub-Signature-256: sha256=...). */
export function signedByMeta(raw: string, header: string | null, secret = env.metaAppSecret): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const want = createHmac("sha256", secret).update(raw, "utf8").digest();
  const got = Buffer.from(header.slice(7), "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Queue Ross's email for each new lead, once each (Meta sends a message again if we were slow to answer). */
export async function queueLeads(events: LeadEvent[]): Promise<number> {
  let queued = 0;
  for (const e of events) {
    const dedupeKey = `meta-lead:${e.leadgenId}`;
    if (await db.job.findUnique({ where: { dedupeKey }, select: { id: true } })) continue;
    const payload = { ...e };
    if (await enqueue(LEAD_JOB, payload, { dedupeKey })) queued++;
  }
  return queued;
}

/** An answer from Meta that trying again won't fix (a bad or expired key, no permission). */
export class MetaRefused extends Error {}

// Meta's error codes that mean "busy, try again later".
const TRY_AGAIN = new Set([1, 2, 4, 17, 32, 341, 613]);

async function graph<T>(path: string, fields: string): Promise<T> {
  const url = `${GRAPH}/${path}?fields=${encodeURIComponent(fields)}&access_token=${encodeURIComponent(env.metaLeadsToken)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const body = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string } } & T;
  if (res.ok && !body.error) return body;
  const code = Number(body.error?.code);
  const message = `Meta ${res.status}${code ? ` (code ${code})` : ""}: ${String(body.error?.message ?? "").slice(0, 200)}`;
  if (res.status >= 500 || TRY_AGAIN.has(code)) throw new Error(message);
  throw new MetaRefused(message);
}

const FULL = "created_time,field_data,form_id,ad_id,ad_name,adset_name,campaign_name,is_organic";
const BASIC = "created_time,field_data,form_id,ad_id,is_organic";

/** The lead with its ad's names; without them if our key can't see the ad account. */
export async function readLead(id: string): Promise<LeadDetails> {
  try {
    return await graph<LeadDetails>(id, FULL);
  } catch (err) {
    if (!(err instanceof MetaRefused) || /code (190|102|463|467)\b/.test(err.message)) throw err;
    return graph<LeadDetails>(id, BASIC);
  }
}

// A form's questions don't change once it's published: read each once per server.
const forms = new Map<string, FormInfo>();
async function readForm(id: string): Promise<FormInfo | null> {
  if (!id) return null;
  const known = forms.get(id);
  if (known) return known;
  const form = await graph<FormInfo>(id, "name,questions").catch(() => null);
  if (form) forms.set(id, form);
  return form;
}

registerJob(LEAD_JOB, async (job) => {
  const event = job.payload as unknown as LeadEvent;
  if (!event?.leadgenId) return;
  if (!env.alertEmail || !emailConfigured()) {
    console.warn(`[meta-leads] no email sent about lead ${event.leadgenId}: GEO_ALERT_EMAIL or the email sender isn't set`);
    return;
  }
  let lead: LeadDetails | null = null;
  let problem: string | null = null;
  if (!env.metaLeadsToken) {
    problem = "We couldn't read their answers: the key to read leads (META_LEADS_TOKEN) isn't set on Railway.";
  } else {
    try {
      lead = await readLead(event.leadgenId);
    } catch (err) {
      const msg = (err as Error).message;
      if (err instanceof MetaRefused) {
        console.error(`[meta-leads] Meta refused to show lead ${event.leadgenId}: ${msg}`);
        problem = `We couldn't read their answers: Meta refused our key (${msg}). The key may need renewing.`;
      } else if (job.attempts < MAX_ATTEMPTS) {
        throw err; // Meta busy or down: try again in a few minutes
      } else {
        problem = `We couldn't read their answers: Meta didn't answer (${msg}).`;
      }
    }
  }
  const form = lead ? await readForm(lead.form_id || event.formId) : null;
  const { subject, html } = leadEmail({ event, lead, form, problem });
  await sendEmail([env.alertEmail], subject, html, undefined, `meta-lead:${event.leadgenId}`);
});
