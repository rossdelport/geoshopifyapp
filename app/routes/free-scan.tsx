import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { serveHome } from "../lib/home-page.server";
import { suggestBusinesses } from "../lib/heatmap.server";
import { markStep, pickForScan, saveAnswers, scanStatus, startScan } from "../lib/free-scan.server";
import { FREE_SCAN_CONSENT, FREE_SCAN_ERRORS, MARKETING_CONSENT } from "../lib/free-scan";
import { readAdTags } from "../lib/book-stats";
import { loomEmbed } from "../lib/vsl/render";
import { clientIp, fromAnotherSite, readSmallForm } from "../lib/public-form.server";
import font from "../fonts/inter-geo.woff2?url";
import rossPhoto from "../home/ross.webp?url";
// The home page's Meta pixel, with no cookie pop-up, like /visibility: visitors in Europe and the UK never get it here.
import pixelHead from "../../design/overview/pixel-head.js?raw";
import raw from "../home/free-scan.html?raw";

// rankwithross.com.au/free-scan: the free Tradie Growth Score (Ross's brief, 13 Dec 2026). Built on the free Google Maps
// check, so the business search, the limits and the map are the same code. Everything is a POST to this address, so
// no name, phone or token is ever in a link (or in the server's request log):
//   intent=find     q, tz                      the Google profiles matching what's typed so far (as /visibility)
//   intent=start    first, mobile, business, cid, asked, tz, suburb, marketing, website (honeypot), the ad's tags
//   intent=pick     token, cid                 "Which one is yours?"
//   intent=status   token                      their scan: progress, then the score
//   intent=answers  token, missedCall, quote   their own two answers ("yes" or "no")
//   intent=event    token, step                pressed play on the video, or "Book a call" (once each)
// The page keeps the token in the browser, so a refresh shows the same scan and never starts another.

// Ross's 3 minute video, once it's recorded and on Loom ("anyone with the link can view"): its share id, the part after
// loom.com/share/. Until then the page says he's still recording it and points to the call.
const FREE_SCAN_LOOM: string | null = null;

const page = raw
  .replaceAll("__FONT_URL__", () => font)
  .replaceAll("__ROSS_PHOTO__", () => rossPhoto)
  .replaceAll("__CONSENT__", () => FREE_SCAN_CONSENT)
  .replaceAll("__MARKETING__", () => MARKETING_CONSENT)
  .replaceAll("__LOOM__", () => (FREE_SCAN_LOOM ? loomEmbed(FREE_SCAN_LOOM) : ""))
  .replace("<!-- META_PIXEL -->", () => `<script>\n${pixelHead.trim()}\n</script>`);

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const res = serveHome(request, page);
  res.headers.set("X-Robots-Tag", "noindex");
  return res;
};

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return json({ ok: false, error: FREE_SCAN_ERRORS.generic }, 405);
  if (fromAnotherSite(request)) return json({ ok: false, error: "Please use rankwithross.com.au/free-scan." }, 403);
  const form = await readSmallForm(request);
  if (!form) return json({ ok: false, error: FREE_SCAN_ERRORS.generic }, 413);
  const intent = form.get("intent");
  try {
    if (intent === "find") return json({ ok: true, list: await suggestBusinesses(form.get("q"), clientIp(request), Date.now(), form.get("tz")) });
    if (intent === "status") {
      const out = await scanStatus(form.get("token"));
      return json(out.result, out.status);
    }
    if (intent === "answers") {
      const out = await saveAnswers(form.get("token"), form.get("missedCall"), form.get("quote"));
      return json(out.result, out.status);
    }
    if (intent === "event") {
      await markStep(form.get("token"), form.get("step"));
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (intent === "pick") {
      const out = await pickForScan(form.get("token"), form.get("cid"));
      return json(out.result, out.status);
    }
    if (intent === "start") {
      const out = await startScan({
        firstName: form.get("first"),
        mobile: form.get("mobile"),
        business: form.get("business"),
        cid: form.get("cid"),
        asked: form.get("asked"),
        timeZone: form.get("tz"),
        suburb: form.get("suburb"),
        marketing: form.get("marketing"),
        honeypot: form.get("website"),
        ad: readAdTags(form),
        ip: clientIp(request),
      });
      return json(out.result, out.status);
    }
    return json({ ok: false, error: FREE_SCAN_ERRORS.generic }, 400);
  } catch (err) {
    console.error(`[free-scan] ${String(intent)} failed`, err);
    return json({ ok: false, error: FREE_SCAN_ERRORS.generic }, 500);
  }
};
