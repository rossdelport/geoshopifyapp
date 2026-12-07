import type { LoaderFunctionArgs } from "react-router";
import { checkAdminPassword } from "../lib/admin.server";
import { cleanTile } from "../lib/extension-tools";
import { clientIp } from "../lib/public-form.server";

// rankwithross.com.au/api/ext-tile/<zoom>/<x>/<y>: one OpenStreetMap map picture for Ross's Chrome extension (7 Dec 2026).
// OpenStreetMap's tile servers turn away pages that send no Referer, and Chrome extension pages send none, so the
// extension's 49-spot map showed "Access blocked" in place of the streets. The extension asks here instead, with Ross's
// admin password in the X-RWR-Key header (like /api/ext), and we fetch the picture from OpenStreetMap with a User-Agent
// that names us, as their tile usage policy asks. A map uses about 12 pictures; each one is kept in memory for a week
// (at most 400), so a map opened twice is fetched once.

const TILE_HOST = "https://tile.openstreetmap.org";
const USER_AGENT = "RankWithRoss/1.0 (+https://rankwithross.com.au)";
const KEEP_MS = 7 * 86_400_000;
const MAX_KEPT = 400;

const kept = new Map<string, { at: number; png: ArrayBuffer }>();

const picture = (png: ArrayBuffer) =>
  new Response(png, { headers: { "Content-Type": "image/png", "Cache-Control": "private, max-age=604800", "X-Robots-Tag": "noindex" } });
const nope = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } });

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const key = request.headers.get("x-rwr-key");
  if (!key) return nope(401);
  if (!checkAdminPassword(key, clientIp(request)).ok) return nope(401);
  const tile = cleanTile(params.z, params.x, params.y);
  if (!tile) return nope(404);

  const id = `${tile.z}/${tile.x}/${tile.y}`;
  const have = kept.get(id);
  if (have && Date.now() - have.at < KEEP_MS) return picture(have.png);

  try {
    const res = await fetch(`${TILE_HOST}/${id}.png`, { headers: { "User-Agent": USER_AGENT, Accept: "image/png" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) return nope(502);
    const png = await res.arrayBuffer();
    kept.delete(id);
    kept.set(id, { at: Date.now(), png });
    while (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
    return picture(png);
  } catch {
    return nope(502);
  }
};
