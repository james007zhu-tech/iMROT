/**
 * Before any page of the app: hand the requested path to server components (x-dcit-path), and ask the gate whether this
 * person may open it (需求清单 v4 V4-P0-01). A refusal ends here — 403 and the 无权限 page — so the refused page's code
 * never runs and none of its data can sit in the HTML or the RSC payload. Server actions posted to a refused page are
 * refused the same way.
 */
import { NextResponse, type NextRequest } from "next/server";
import { gateKey } from "@/lib/gate-key";

import { onPortalHost, portalOnly } from "@/lib/portal";

export async function middleware(req: NextRequest) {
  const path = req.nextUrl.pathname + req.nextUrl.search;
  const headers = new Headers(req.headers);
  headers.set("x-dcit-path", path);
  // 长期客户门户 (朱总 2026-12-02): on the customers' host there is nothing but the portal. /<slug> is that customer's own
  // door (the address stays as typed); every other path of the staff system leads to the portal's sign-in.
  if (onPortalHost(req.headers.get("host"))) {
    const seg = req.nextUrl.pathname.split("/").filter(Boolean);
    const to = req.nextUrl.clone();
    // 一个域名、一家一个入口 (朱总 2026-12-22): /<code> is that company's door — a customer's or a supplier's, the page finds out which
    if (seg.length === 1 && /^[a-z][a-z0-9-]{1,39}$/i.test(seg[0])) { to.pathname = `/portal/at/${seg[0].toLowerCase()}`; return NextResponse.rewrite(to, { request: { headers } }); }
    // a file of the site itself (fonts, the home-screen manifest, icons) is served as it is
    if (/\.[a-z0-9]{2,5}$/i.test(req.nextUrl.pathname)) return NextResponse.next({ request: { headers } });
    // the old customers' host, until it is switched off (PORTAL_ONLY=on): as before, everything else leads to the general sign-in
    if ((req.headers.get("host") ?? "").toLowerCase().startsWith("customer.")) return NextResponse.redirect(new URL("/portal", `${req.headers.get("x-forwarded-proto") ?? "https"}://${req.headers.get("host")}`));
    // the bare domain and every other path: a notice that names no company (a signed-in person is sent on to their own home)
    to.pathname = "/portal/door"; to.search = "";
    return NextResponse.rewrite(to, { request: { headers } });
  }
  // 旧地址全废掉: after PORTAL_ONLY=on the old customers' host answers with the same notice, nothing else
  if (portalOnly() && (req.headers.get("host") ?? "").toLowerCase().startsWith("customer.")) { const to = req.nextUrl.clone(); to.pathname = "/portal/door"; to.search = "?gone=1"; return NextResponse.rewrite(to, { request: { headers } }); }
  if (req.nextUrl.pathname === "/no-access" && req.method !== "GET" && req.method !== "HEAD") return new NextResponse("NO_ACCESS:roles=MD", { status: 403, headers: { "content-type": "text/plain" } }); // nothing is ever posted to the 无权限 page (N-43)
  if (req.nextUrl.pathname === "/no-access") return NextResponse.rewrite(req.nextUrl, { status: 403, request: { headers } }); // every refusal answers 403 (派修单 v2 第 9 条)
  if (req.cookies.has("dcit_session")) {
    try {
      const r = await fetch(`http://127.0.0.1:${process.env.PORT || "3000"}/api/gate?path=${encodeURIComponent(path)}`, { headers: { cookie: req.headers.get("cookie") ?? "", "x-dcit-gate": gateKey() }, cache: "no-store" });
      const g = (await r.json()) as { ok?: boolean; roles?: string; scope?: boolean };
      if (r.ok && g.ok === false) {
        // N-43 (2026-11-18): a refused save is answered right here. Rewriting a server-action POST to the 无权限 page made
        // the server run the action against that page over and over until it ran out of memory — one such request from
        // an account without the right took the whole system down. A POST gets a bare 403; the page (app/error.tsx)
        // reads the marker and shows the 无权限 page.
        if (req.method !== "GET" && req.method !== "HEAD") return new NextResponse(`NO_ACCESS:${g.scope ? "scope=1" : `roles=${encodeURIComponent(g.roles ?? "MD")}`}`, { status: 403, headers: { "content-type": "text/plain" } });
        const to = req.nextUrl.clone(); to.pathname = "/no-access"; to.search = g.scope ? "?scope=1" : `?roles=${encodeURIComponent(g.roles ?? "MD")}`;
        headers.set("x-dcit-path", "/no-access");
        return NextResponse.rewrite(to, { status: 403, request: { headers } });
      }
    } catch (e) { console.error("[gate] could not be asked:", (e as Error).message); /* the template and the pages' own checks still stand */ }
  }
  return NextResponse.next({ request: { headers } });
}
export const config = { matcher: ["/((?!_next/|api/|brand/|uploads/|favicon|portal|partner|faults|login|forgot|reset|verify/).*)"] };
