import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { serveHome } from "../lib/home-page.server";
import { bookCall, freeSlots, type BookResult } from "../lib/booking.server";
import { BOOK_ERRORS, SALES } from "../lib/booking";
import { readAdTags } from "../lib/book-stats";
import { bookingNiche } from "../lib/vsl/pages";
import { saveAnswers, saveBookView, visitorId } from "../lib/book-stats.server";
import { clientIp, fromAnotherSite, readSmallForm } from "../lib/public-form.server";
import font from "../fonts/inter-geo.woff2?url";
import rossPhoto from "../home/ross.webp?url";
// The home page's Meta pixel and cookie notice, from the same files the home page copies.
import pixelHead from "../../design/overview/pixel-head.js?raw";
import cookieScript from "../../design/overview/parts/47-cookies.js?raw";
import raw from "../home/book.html?raw";

// rankwithross.com.au/book: book a call with Ross (Ross, 3 Nov 2026). Every "Get started" button on the home page opens it.
// GET: the page (app/home/book.html) with Ross's free times from his Google Calendar, or "Text Ross" when his
// calendar isn't connected yet. Above the times, two questions (Ross, 6 Nov 2026): a Shopify brand? and sales a month;
// the times only show for a Shopify brand selling A$5,000 or more a month. POST: urlencoded `start` (one of those
// times), `name`, `email`, `store`, `shopify` ("yes"), `sales` (a value from SALES), `website` (honeypot) and the utm_*
// tags, or `for` (a niche page's slug) in place of `shopify` and `sales`, plus `tz` (their browser's time zone) and
// `map` (the free map check they came from, if any); JSON reply BookResult. The call goes into Ross's calendar with a Meet link.
// POST `seen=1` (sent by the page once it is on screen, with the same tags): counts the visit for the ad chart on the
// admin Overview (lib/book-stats.server.ts), reply 204. POST `answered=1` with `shopify` and `sales` (sent when someone
// answers the two questions, with the same tags): counts their answers, once a person a day, even if they don't book.

const base = raw
  .replaceAll("__FONT_URL__", () => font)
  .replace("__ROSS_PHOTO__", () => rossPhoto)
  .replace("<!-- SALES_OPTIONS -->", () => SALES.map((s) => `<option value="${s.value}"${s.fit ? "" : " data-small"}>${s.label}</option>`).join(""));
const page = base
  .replace("<!-- META_PIXEL -->", () => `<script>\n${pixelHead.trim()}\n</script>`)
  .replace("<!-- COOKIE_SCRIPT -->", () => `<script>\n${cookieScript.trim()}\n</script>`);

// /book?embed=1 (Ross, 17 Nov 2026: "put the actual booking calender here instead of the button"): the calendar alone,
// in a frame right under the video on the niche pages (/for/<niche>, app/lib/vsl/render.ts). No pixel or cookie notice
// of its own: the page around it has them, and the calendar tells Meta through that page's pixel. It counts for the ad
// chart once the calendar is on screen, and only this site may frame it.
const embedPage = base.replace('<html lang="en">', () => '<html lang="en" data-embed>');

// /book?for=<slug>, from a niche page (Ross, 17 Nov 2026: mortgage brokers, solar installers, buyers agents, tradies):
// they aren't online stores, so the store questions go (the page's script sees data-for and shows the times at once)
// and the words say "business" instead of "store". The booking carries the slug, so Ross sees which page it came from.
function forNiche(html: string, slug: string): string {
  return html
    .replace("<body>", () => `<body data-for="${slug}">`)
    .replaceAll("We’ll chat about your store and see", "We’ll chat about your business and see")
    .replaceAll("Your store’s website", "Your website")
    // plain "$" like the niche pages (Ross, 17 Nov 2026: his ads only target Australia)
    .replaceAll(">A$397 a month", ">$397 a month")
    .replace('placeholder="you@yourstore.com"', 'placeholder="you@yourbusiness.com.au"')
    .replace('placeholder="yourstore.com.au"', 'placeholder="yourbusiness.com.au"');
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const slots = await freeSlots();
  const url = new URL(request.url);
  const niche = bookingNiche(url.searchParams.get("for"));
  const shell = url.searchParams.get("embed") === "1" ? embedPage : page;
  const html = niche ? forNiche(shell, niche.slug) : shell;
  const res = serveHome(request, html.replace("__SLOTS__", () => JSON.stringify(slots).replace(/</g, "\\u003c")));
  // The free times change as calls are booked, so the page is never kept in a cache.
  res.headers.set("Cache-Control", "no-store");
  // Only our own pages may show the calendar in a frame (no other site can dress it up as theirs).
  res.headers.set("Content-Security-Policy", "frame-ancestors 'self'");
  return res;
};

const reply = (body: BookResult, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return reply({ ok: false, error: BOOK_ERRORS.generic }, 405);
  if (fromAnotherSite(request)) return reply({ ok: false, error: BOOK_ERRORS.crossSite }, 403);
  const form = await readSmallForm(request);
  if (!form) return reply({ ok: false, error: BOOK_ERRORS.generic }, 413);
  const ad = readAdTags(form);
  if (form.get("seen") === "1") {
    await saveBookView(ad, visitorId(request)).catch((err) => console.error("[book] could not count a visit", err));
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (form.get("answered") === "1") {
    await saveAnswers(ad, visitorId(request), { shopify: form.get("shopify"), sales: form.get("sales") }).catch((err) => console.error("[book] could not count the answers", err));
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const out = await bookCall({
      start: form.get("start"),
      name: form.get("name"),
      email: form.get("email"),
      store: form.get("store"),
      shopify: form.get("shopify"),
      sales: form.get("sales"),
      niche: form.get("for"),
      map: form.get("map"),
      tz: form.get("tz"),
      honeypot: form.get("website"),
      from: Object.fromEntries(["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"].map((k) => [k, form.get(k)])),
      ad,
      ip: clientIp(request),
    });
    return reply(out.result, out.status);
  } catch (err) {
    console.error("[book] could not book a call", err);
    return reply({ ok: false, error: BOOK_ERRORS.generic }, 500);
  }
};
