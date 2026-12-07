import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { env } from "../lib/env.server";
import { leadEvents } from "../lib/meta-leads";
import { queueLeads, signedByMeta } from "../lib/meta-leads.server";

// rankwithross.com.au/webhooks/meta-leads: Meta tells us here about every new lead from the forms in Ross's Facebook and
// Instagram ads (lib/meta-leads.server.ts emails him each one). GET is Meta checking the address when the webhook is
// set up; POST is a new lead, signed with the Meta app's secret.

const MAX_BODY = 64_000;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const q = new URL(request.url).searchParams;
  const ok = env.metaVerifyToken && q.get("hub.mode") === "subscribe" && q.get("hub.verify_token") === env.metaVerifyToken;
  if (!ok) return new Response("Not found", { status: 404 });
  return new Response(String(q.get("hub.challenge") ?? "").slice(0, 200), { headers: { "content-type": "text/plain" } });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  if (!env.metaAppSecret) return new Response("Not set up", { status: 503 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response("Too big", { status: 413 });
  if (!signedByMeta(raw, request.headers.get("x-hub-signature-256"))) return new Response("Bad signature", { status: 401 });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response("Bad body", { status: 400 });
  }
  const events = leadEvents(body);
  // A database hiccup answers 500, so Meta sends the message again later and the lead isn't lost.
  const queued = await queueLeads(events);
  if (events.length) console.log(`[meta-leads] ${events.length} new lead(s) from Meta, ${queued} queued`);
  return new Response("OK");
};
