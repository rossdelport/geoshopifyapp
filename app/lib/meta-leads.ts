// Leads from the forms in Ross's Facebook and Instagram ads (Ross, 7 Dec 2026: "when someone completes a lead form from
// my ads, can that be sent to me via email too?"). Meta tells rankwithross.com.au/webhooks/meta-leads about every new
// lead on the Rank with Ross page (any form, so a new form is never missed); lib/meta-leads.server.ts reads the lead
// from Meta and emails Ross. This file is the pure part: reading Meta's message and writing the email.

import { SITE } from "./tools/site";

/** One new lead, as Meta's webhook names it. Only ids: the person's answers are read from Meta when the email is made. */
export interface LeadEvent {
  leadgenId: string;
  pageId: string;
  formId: string;
  adId: string;
  createdTime: number; // seconds
}

/** The new leads in one webhook message ({ object: "page", entry: [{ changes: [{ field: "leadgen", value }] }] }). */
export function leadEvents(body: unknown): LeadEvent[] {
  const out: LeadEvent[] = [];
  const b = body as { object?: unknown; entry?: unknown } | null;
  if (!b || b.object !== "page" || !Array.isArray(b.entry)) return out;
  for (const entry of b.entry as { id?: unknown; changes?: unknown }[]) {
    if (!entry || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes as { field?: unknown; value?: Record<string, unknown> }[]) {
      if (change?.field !== "leadgen" || !change.value) continue;
      const v = change.value;
      const id = String(v.leadgen_id ?? "");
      if (!/^\d{1,30}$/.test(id)) continue;
      const idOf = (x: unknown) => (/^\d{1,30}$/.test(String(x ?? "")) ? String(x) : "");
      out.push({
        leadgenId: id,
        pageId: idOf(v.page_id ?? entry.id),
        formId: idOf(v.form_id),
        adId: idOf(v.ad_id),
        createdTime: Number(v.created_time) || 0,
      });
    }
  }
  return out;
}

/** A lead as Meta's Graph API returns it (GET /<lead id>). */
export interface LeadDetails {
  created_time?: string;
  field_data?: { name?: string; values?: unknown[] }[];
  form_id?: string;
  ad_id?: string;
  ad_name?: string;
  adset_name?: string;
  campaign_name?: string;
  is_organic?: boolean;
}

/** A form's name and questions (GET /<form id>?fields=name,questions), so answers show with the question asked. */
export interface FormInfo {
  name?: string;
  questions?: { key?: string; label?: string; type?: string; options?: { key?: string; value?: string }[] }[];
}

// Meta's own field names for the usual contact questions.
const LABELS: Record<string, string> = {
  full_name: "Name",
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  work_email: "Work email",
  phone_number: "Phone",
  work_phone_number: "Work phone",
  company_name: "Business",
  job_title: "Job title",
  website: "Website",
  city: "Town or city",
  state: "State",
  post_code: "Postcode",
  zip: "Postcode",
  street_address: "Address",
};

const first = (v: unknown[] | undefined) => (Array.isArray(v) ? String(v[0] ?? "").trim() : "");

/** Each answer once, in the form's order, with the question as it was shown. */
export function answers(lead: LeadDetails | null, form: FormInfo | null): { key: string; label: string; value: string }[] {
  const qs = new Map((form?.questions ?? []).filter((q) => q.key).map((q) => [q.key!, q]));
  return (lead?.field_data ?? [])
    .filter((f) => f?.name)
    .map((f) => {
      const key = f.name!;
      const q = qs.get(key);
      const raw = (Array.isArray(f.values) ? f.values : []).map((v) => String(v ?? "").trim()).filter(Boolean);
      // A multiple choice answer can come back as the option's key: show the words the person tapped.
      const value = raw.map((v) => q?.options?.find((o) => o.key === v)?.value || v).join(", ");
      const label = q?.label?.trim() || LABELS[key] || key.replace(/[_?]+/g, " ").trim().replace(/^./, (c) => c.toUpperCase());
      return { key, label, value };
    });
}

/** The person's name, business, phone and email from the usual contact questions. */
export function contact(lead: LeadDetails | null) {
  const get = (...names: string[]) => {
    for (const n of names) {
      const v = first(lead?.field_data?.find((f) => f?.name === n)?.values);
      if (v) return v;
    }
    return "";
  };
  const name = get("full_name") || [get("first_name"), get("last_name")].filter(Boolean).join(" ");
  return {
    name,
    firstName: name.split(/\s+/)[0] || "",
    business: get("company_name"),
    phone: get("phone_number", "work_phone_number"),
    email: get("email", "work_email"),
  };
}

/** An Australian number written the way people read it (+61412345678 → 0412 345 678); anything else as typed. */
export function phoneForReading(raw: string): string {
  const d = raw.replace(/[^\d+]/g, "");
  const local = d.startsWith("+61") ? "0" + d.slice(3) : d.startsWith("61") && d.length === 11 ? "0" + d.slice(2) : d;
  if (/^04\d{8}$/.test(local)) return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
  if (/^0[2378]\d{8}$/.test(local)) return `(${local.slice(0, 2)}) ${local.slice(2, 6)} ${local.slice(6)}`;
  return raw.trim();
}

/** The number to dial: Australian numbers as +61..., others as typed (digits and a leading +). */
export function phoneToDial(raw: string): string {
  const d = raw.replace(/[^\d+]/g, "");
  if (/^0[2-478]\d{8}$/.test(d)) return "+61" + d.slice(1);
  if (/^61\d{9}$/.test(d)) return "+" + d;
  return d;
}

/** Meta's lead testing tool fills every answer with "<test lead: dummy data for ...>". */
export const isTestLead = (lead: LeadDetails | null) =>
  Boolean(lead?.field_data?.some((f) => /test lead/i.test(first(f?.values))));

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const perth = (d: Date) =>
  d.toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" });

export const LEADS_CENTER = "https://business.facebook.com/latest/leads_center";

/** When the person sent the form: Meta's lead time, else the webhook's, else now. */
export function sentAt(event: LeadEvent, lead: LeadDetails | null, now = new Date()): Date {
  const t = lead?.created_time ? Date.parse(lead.created_time) : NaN;
  if (!Number.isNaN(t)) return new Date(t);
  return event.createdTime ? new Date(event.createdTime * 1000) : now;
}

/**
 * Ross's email about one lead. `problem` is set when the lead's answers couldn't be read from Meta: the email still
 * goes, so he never misses a lead, and says where to see it.
 */
export function leadEmail(input: {
  event: LeadEvent;
  lead: LeadDetails | null;
  form: FormInfo | null;
  problem?: string | null;
  now?: Date;
}): { subject: string; html: string } {
  const { event, lead, form, problem } = input;
  const c = contact(lead);
  const test = isTestLead(lead);
  const who = [c.name, c.business].filter(Boolean).join(", ") || (c.phone ? phoneForReading(c.phone) : "") || "someone";
  const subject = lead ? `${test ? "Test lead" : "New lead"}: ${who}` : "New lead from your ad form (open Meta to see it)";

  const dial = c.phone ? phoneToDial(c.phone) : "";
  const callName = c.firstName || "them";
  const button = (href: string, text: string, bg: string) =>
    `<a href="${esc(href)}" style="display:inline-block;background:${bg};color:#fff;padding:12px 18px;border-radius:10px;text-decoration:none;font-weight:700;font-size:18px;margin:0 8px 8px 0">${esc(text)}</a>`;

  // Their contact details first, then their answers to the form's questions, in the form's order.
  const all = answers(lead, form).filter((a) => !["full_name", "first_name", "last_name"].includes(a.key));
  const shown = [...all.filter((a) => a.key in LABELS), ...all.filter((a) => !(a.key in LABELS))];
  const rows = shown
    .map((a) => {
      const value =
        a.key === "email" || a.key === "work_email"
          ? `<a href="mailto:${esc(a.value)}">${esc(a.value)}</a>`
          : a.key === "phone_number" || a.key === "work_phone_number"
            ? `<a href="tel:${esc(phoneToDial(a.value))}">${esc(phoneForReading(a.value))}</a>`
            : a.key === "website" && /^https?:\/\//i.test(a.value)
              ? `<a href="${esc(a.value)}">${esc(a.value)}</a>`
              : esc(a.value || "(no answer)");
      return `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top">${esc(a.label)}</td><td style="padding:6px 0;font-weight:600;vertical-align:top">${value}</td></tr>`;
    })
    .join("");

  const from = [
    lead?.ad_name ? `ad “${lead.ad_name}”` : event.adId || lead?.ad_id ? `ad ${lead?.ad_id || event.adId}` : "",
    lead?.adset_name ? `ad set “${lead.adset_name}”` : "",
    lead?.campaign_name ? `campaign “${lead.campaign_name}”` : "",
  ].filter(Boolean);
  const formLine = form?.name ? `“${form.name}”` : event.formId || "";

  const lines = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5;color:#111;max-width:560px">`,
    test ? `<p style="margin:0 0 8px;padding:8px 12px;background:#fff4d6;border-radius:8px">This is a test lead from Meta's testing tool, not a real person.</p>` : "",
    `<p style="margin:0;font-size:14px;color:#666">New lead from your ad form</p>`,
    `<p style="margin:0 0 14px;font-size:22px;font-weight:700">${esc(lead ? who : "Someone just filled in your form")}</p>`,
    dial
      ? `<p style="margin:0 0 6px">${button(`tel:${dial}`, `Call ${callName}: ${phoneForReading(c.phone)}`, "#1a7f37")}${button(`sms:${dial}`, `Text ${callName}`, "#6c5cf2")}</p>`
      : lead
        ? `<p><b>No phone number in this lead.</b></p>`
        : "",
    problem
      ? `<p style="padding:10px 12px;background:#fdecea;border-radius:8px">${esc(problem)} See their answers in <a href="${LEADS_CENTER}">Meta's Leads Center</a>.</p>`
      : "",
    rows ? `<table style="border-collapse:collapse;margin:8px 0 14px">${rows}</table>` : "",
    from.length || formLine
      ? `<p><b>Came from:</b> ${esc([...from, formLine ? `form ${formLine}` : ""].filter(Boolean).join(", "))}${lead?.is_organic ? " (not from an ad)" : ""}</p>`
      : "",
    `<p style="color:#666;font-size:14px">Sent ${esc(perth(sentAt(event, lead, input.now)))}, Perth time. Every lead is also in <a href="${LEADS_CENTER}">Meta's Leads Center</a>. If they go on to make their free map, you get a second email about it. <a href="${SITE}/dash/admin/maps">Admin, Map checks</a></p>`,
    `</div>`,
  ];
  return { subject, html: lines.filter(Boolean).join("\n") };
}
