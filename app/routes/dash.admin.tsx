import type { LoaderFunctionArgs } from "react-router";
import { Outlet, useLocation, useNavigation } from "react-router";
import { requireAdmin } from "../lib/admin.server";
import { AdminSkeleton, PageHead, Tabs, useSlowLoad } from "../components/web";

// rankwithross.com.au/dash/admin: Ross's admin area (lib/admin.server.ts). Everyone else gets "Not found".

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await requireAdmin(request);
  return null;
};

// The admin check runs when the area opens; each admin page and button checks again for itself, so this frame
// never needs reloading.
export const shouldRevalidate = () => false;

const TABS = [
  { to: "/dash/admin", label: "Overview", end: true },
  { to: "/dash/admin/calls", label: "Calls" },
  { to: "/dash/admin/maps", label: "Map checks" },
  { to: "/dash/admin/leads", label: "Leads" },
  { to: "/dash/admin/reports", label: "Reports" },
  { to: "/dash/admin/usage", label: "Usage" },
  { to: "/dash/admin/users", label: "Users" },
  { to: "/dash/admin/waitlist", label: "Waitlist" },
  { to: "/dash/admin/giveaway", label: "Giveaway" },
  { to: "/dash/admin/support", label: "Support" },
  { to: "/dash/admin/blog", label: "Blog" },
  { to: "/dash/admin/system", label: "System" },
];

export default function Admin() {
  const nav = useNavigation();
  const here = useLocation().pathname;
  // While another admin tab loads, its tab is chosen straight away and its numbers show as grey shapes.
  const loading = nav.state === "loading" && !nav.formMethod && nav.location.pathname.startsWith("/dash/admin") ? nav.location : null;
  const next = loading?.pathname ?? null;
  const slow = useSlowLoad(next && next !== here ? loading!.key : null);
  const path = next ?? here;
  const active = (t: (typeof TABS)[number]) => (t.end ? path === t.to : path.startsWith(t.to));
  return (
    <>
      <PageHead title="Admin" right={<span className="w-chip">Only you can see this</span>} />
      <Tabs label="Admin" items={TABS.map((t) => ({ to: t.to, label: t.label, active: active(t) }))} />
      {next && next !== here && slow ? <AdminSkeleton /> : <Outlet />}
    </>
  );
}
