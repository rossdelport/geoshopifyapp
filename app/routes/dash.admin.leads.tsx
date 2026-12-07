import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";
import db from "../db.server";
import { requireAdmin } from "../lib/admin.server";

// Admin > Leads (Ross, 7 Dec 2026: "save any business as a lead with one click, straight into the hub"): businesses Ross
// saved from his Chrome extension as people to call, newest first. Only their public Google details, what looked weak,
// and Ross's own note. Saving the same business again updates its row (ExtLead, by Google's id).

const perth = (iso: string) =>
  new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Australia/Perth" });

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireAdmin(request);
  const rows = await db.extLead.findMany({ orderBy: { updatedAt: "desc" }, take: 500 });
  return {
    rows: rows.map((r) => ({
      id: r.id,
      when: r.updatedAt.toISOString(),
      cid: r.cid,
      name: r.name,
      phone: r.phone,
      website: r.website,
      address: r.address ?? "Address hidden on Google",
      category: r.category,
      stars: r.rating !== null && r.reviews ? `${r.rating.toFixed(1)} stars, ${r.reviews.toLocaleString("en-AU")} reviews` : r.reviews === 0 ? "No reviews" : null,
      search: r.keyword ? `${r.keyword}${r.area ? ` in ${r.area}` : ""}${r.place !== null ? `: ${r.place >= 1 ? `#${r.place}` : "not in the top 20"}` : ""}` : null,
      score: r.score,
      flags: r.flags,
      note: r.note ?? "",
    })),
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  await requireAdmin(request);
  const form = await request.formData();
  const id = String(form.get("id") ?? "");
  if (form.get("intent") === "delete") await db.extLead.deleteMany({ where: { id } });
  if (form.get("intent") === "note") {
    const note = String(form.get("note") ?? "").trim().slice(0, 1000);
    await db.extLead.updateMany({ where: { id }, data: { note: note || null } });
  }
  return null;
};

export default function AdminLeads() {
  const { rows } = useLoaderData<typeof loader>();
  return (
    <section className="w-sec">
      <div className="w-sec-head">
        <h2>
          {rows.length} {rows.length === 1 ? "lead" : "leads"} saved
        </h2>
        <p>Businesses you saved from the Rank with Ross Chrome extension, newest first. Times are Perth time.</p>
      </div>
      <div className="w-box w-table-wrap">
        <table className="w-table">
          <thead>
            <tr>
              <th>Saved</th>
              <th>Business</th>
              <th>Phone</th>
              <th>On Google</th>
              <th>What looked weak</th>
              <th>Your note</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="num">{perth(r.when)}</td>
                <td className="w-q">
                  <a href={`https://maps.google.com/?cid=${r.cid}`} target="_blank" rel="noreferrer">
                    {r.name}
                  </a>
                  <div style={{ color: "var(--muted, #6b6f76)", fontSize: 13 }}>
                    {[r.category, r.address].filter(Boolean).join(" · ")}
                    {r.website ? (
                      <>
                        {" · "}
                        <a href={/^https?:\/\//.test(r.website) ? r.website : `https://${r.website}`} target="_blank" rel="noreferrer">
                          {r.website}
                        </a>
                      </>
                    ) : null}
                  </div>
                </td>
                <td className="num">{r.phone ? <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>{r.phone}</a> : "None"}</td>
                <td>
                  {r.stars ?? ""}
                  {r.search ? <div style={{ color: "var(--muted, #6b6f76)", fontSize: 13 }}>{r.search}</div> : null}
                  {r.score !== null ? <div style={{ color: "var(--muted, #6b6f76)", fontSize: 13 }}>Profile score {r.score}</div> : null}
                </td>
                <td>{r.flags ?? "Nothing stood out"}</td>
                <td>
                  <Form method="post" style={{ display: "flex", gap: 6 }}>
                    <input type="hidden" name="id" value={r.id} />
                    <input type="hidden" name="intent" value="note" />
                    <input name="note" defaultValue={r.note} placeholder="Called, left a message..." aria-label={`Note for ${r.name}`} style={{ minWidth: 160 }} />
                    <button className="w-link-btn" type="submit">
                      Save
                    </button>
                  </Form>
                </td>
                <td>
                  <Form method="post" onSubmit={(e) => !window.confirm(`Delete ${r.name}?`) && e.preventDefault()}>
                    <input type="hidden" name="id" value={r.id} />
                    <button className="w-link-btn" type="submit" name="intent" value="delete">
                      Delete
                    </button>
                  </Form>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows.length ? <p className="w-empty">No leads yet. In the extension, press “Save as a lead” on any business.</p> : null}
      </div>
    </section>
  );
}
