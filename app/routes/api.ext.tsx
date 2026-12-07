import type { ActionFunctionArgs } from "react-router";
import { checkAdminPassword } from "../lib/admin.server";
import { EXTENSION_ERRORS } from "../lib/extension";
import { checkForExtension, findForExtension, startMapForExtension } from "../lib/extension.server";
import { aiForExtension, areaForExtension, listingsForExtension, saveLeadForExtension, siteForExtension } from "../lib/extension-tools.server";
import { clientIp } from "../lib/public-form.server";

// rankwithross.com.au/api/ext: what Ross's Chrome extension asks (Ross, 7 Dec 2026; the extension is in the
// rossdelport/rank-with-ross-extension repo). Only for Ross: every request carries his admin password in the
// X-RWR-Key header (GEO_ADMIN_PASSWORD, with the same wrong-try limits as rankwithross.com.au/admin). The extension
// holds no other keys, and nothing here is paid for until he presses a button in it.
// POST JSON { intent, ... }:
//   "hello": is the password right? { ok: true }
//   "find": { q, tz }: the Google profiles that match a typed name.
//   "check": { cid, name, lat, lng, keyword, suburb, tz }: the business against the top 3 (lib/extension.server.ts).
//   "map": { cid, name, keyword, lat, lng, ... }: start the 49-spot map; the extension then reads /visibility?poll=<id>.
// Version 2 (7 Dec 2026, lib/extension-tools.server.ts):
//   "site": { website, name, phone, services }: the website check.
//   "ai": { name, website, trade, place }: ask ChatGPT, Gemini and Google's AI "best <trade> in <place>".
//   "area": { keyword, suburb | lat+lng }: Google Maps from any suburb, why the top 3 are there, weak profiles.
//   "listings": { name, area }: which listing sites Google shows the business on.
//   "lead": { cid, name, ... }: save a business in Admin > Leads.
// Map pictures come from /api/ext-tile/<z>/<x>/<y> (routes/api.ext-tile.$z.$x.$y.tsx).
// Extension pages may call this from any site's tab because the extension has permission for this address; ordinary
// web pages can't read the answers (no CORS headers here).

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

export const loader = async () => reply({ ok: false, error: EXTENSION_ERRORS.generic }, 405);

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return reply({ ok: false, error: EXTENSION_ERRORS.generic }, 405);
  const key = request.headers.get("x-rwr-key");
  if (!key) return reply({ ok: false, error: EXTENSION_ERRORS.noKey, auth: true }, 401);
  const auth = checkAdminPassword(key, clientIp(request));
  if (!auth.ok) return reply({ ok: false, error: auth.error, auth: true }, 401);

  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 8_192) return reply({ ok: false, error: EXTENSION_ERRORS.generic }, 413);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return reply({ ok: false, error: EXTENSION_ERRORS.generic }, 400);
  }

  try {
    switch (body.intent) {
      case "hello":
        return reply({ ok: true });
      case "find": {
        const out = await findForExtension(body.q, body.tz);
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "check": {
        const out = await checkForExtension({ cid: body.cid, name: body.name, lat: body.lat, lng: body.lng, keyword: body.keyword, suburb: body.suburb, timeZone: body.tz });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "map": {
        const out = await startMapForExtension({
          cid: body.cid,
          name: body.name,
          keyword: body.keyword,
          lat: body.lat,
          lng: body.lng,
          address: body.address,
          category: body.category,
          rating: body.rating,
          reviews: body.reviews,
          suburb: body.suburb,
        });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "site": {
        const out = await siteForExtension({ website: body.website, name: body.name, phone: body.phone, services: body.services });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "ai": {
        const out = await aiForExtension({ name: body.name, website: body.website, trade: body.trade, place: body.place });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "area": {
        const out = await areaForExtension({ keyword: body.keyword, suburb: body.suburb, lat: body.lat, lng: body.lng, timeZone: body.tz });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "listings": {
        const out = await listingsForExtension({ name: body.name, area: body.area });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      case "lead": {
        const out = await saveLeadForExtension({ ...body, cid: body.cid, name: body.name });
        return out.ok ? reply(out) : reply(out, out.status);
      }
      default:
        return reply({ ok: false, error: EXTENSION_ERRORS.generic }, 400);
    }
  } catch (err) {
    console.error("[extension] a request failed", err);
    return reply({ ok: false, error: EXTENSION_ERRORS.generic }, 500);
  }
};
