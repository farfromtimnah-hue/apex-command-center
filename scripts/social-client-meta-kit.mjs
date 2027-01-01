// Shared by the client Meta app tests (not a test itself: the name does not start with test-).
// A fake Meta that knows ONE app (its id and secret): a token call for any other app fails, and every Graph call is checked for an
// appsecret_proof made with that app's secret. An optional `sim` answers the Page subscription edge (see test-social-subscription-guard.mjs).
import { createHmac } from "node:crypto";
import { clientPlatform, portal, portalDeps, CLIENT_PAGE, CLIENT_IG, CLIENT_TOKEN } from "./social-client-test-kit.mjs";
import { socialMetaCallback, CONNECT_SCOPES, CONNECT_REDIRECT_URI } from "../worker/social-connect.mjs";

export const FB_USER = "10000000000000001", USER_SHORT = "USER-SHORT-TOKEN-FAKE-5", USER_LONG = "USER-LONG-TOKEN-FAKE-6";
export const proofOf = (secret, token) => createHmac("sha256", secret).update(token).digest("hex");

// A fake Meta that knows ONE app (its id and secret): a token call for any other app fails, and every Graph call is checked for an
// appsecret_proof made with that app's secret. It keeps the answers so a test can read which app was asked.
export function fakeMeta(env, app, sim) {
    const p = clientPlatform(env);
    Object.assign(p, { tokenCalls: [], graph: [], badProof: 0, noProof: 0 });
    const inner = p.deps.fetch;
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.deps.fetch = async (url, init) => {
        const u = new URL(url);
        const path = u.pathname.replace(/^\/v\d+\.\d+/, "");
        const auth = init && init.headers && init.headers.Authorization;
        const method = (init && init.method) || "GET";
        if (u.hostname === "graph.facebook.com" && path === "/oauth/access_token") {
            const params = Object.fromEntries(new URLSearchParams(init.body));
            p.tokenCalls.push({ client_id: params.client_id, secretOk: params.client_secret === app.secret, inUrl: u.search.length > 1 });
            if (params.client_secret !== app.secret || params.client_id !== app.id) { return reply({ error: { code: 101, message: "bad app" } }, 400); }
            if (params.grant_type === "fb_exchange_token") { return params.fb_exchange_token === USER_SHORT ? reply({ access_token: USER_LONG }) : reply({ error: { code: 190 } }, 400); }
            if (params.code === "GOODCODE" && params.redirect_uri === CONNECT_REDIRECT_URI) { return reply({ access_token: USER_SHORT }); }
            return reply({ error: { code: 100 } }, 400);
        }
        if (u.hostname === "graph.facebook.com" && auth) {
            const token = String(auth).replace(/^Bearer /, "");
            const proof = method === "GET" ? u.searchParams.get("appsecret_proof") : (init.body ? JSON.parse(init.body).appsecret_proof : null);
            const body = method !== "GET" && init.body ? JSON.parse(init.body) : null;
            p.graph.push({ path, method, token, proof, body });
            if (!proof) { p.noProof++; } else if (proof !== proofOf(app.secret, token)) { p.badProof++; }
            if (token === USER_LONG) {
                if (path === "/me") { return reply({ id: FB_USER }); }
                if (path === "/me/permissions") { return reply({ data: CONNECT_SCOPES.map((s) => ({ permission: s, status: "granted" })) }); }
                if (path === "/me/accounts") { return reply({ data: [{ id: CLIENT_PAGE, name: "Client Test Page", access_token: CLIENT_TOKEN, tasks: ["MANAGE"], instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }] }); }
            }
            if (/^\/\d+\/subscribed_apps$/.test(path)) {
                if (sim) { const a = sim.answer(method, path.split("/")[1], token, body); return reply(a.body, a.status); }
                return reply({ success: true });
            }
            if (token === CLIENT_TOKEN && path === "/" + CLIENT_PAGE && /instagram_business_account/.test(u.searchParams.get("fields") || "")) { return reply({ id: CLIENT_PAGE, instagram_business_account: { id: CLIENT_IG, username: "clienttest" } }); }
        }
        return await inner(url, init);
    };
    return p;
}
export async function connectWhole(env, p) {
    const s = await portal(env, p, "client:test", "POST", "/api/portal/social/connect/start", { body: {} });
    if (s.status !== 200) { return { start: s }; }
    const state = new URL(s.json.url).searchParams.get("state");
    const res = await socialMetaCallback(new Request("https://apex-api.farfromtimnah.workers.dev/api/social/meta/callback?" + new URLSearchParams({ code: "GOODCODE", state }).toString()), env, portalDeps(env, p));
    const pending = new URL(res.headers.get("Location")).searchParams.get("social_connect");
    const pages = await portal(env, p, "client:test", "GET", "/api/portal/social/connect/pages", { query: { pending } });
    const pick = pages.json && pages.json.pages && pages.json.pages[0] ? await portal(env, p, "client:test", "POST", "/api/portal/social/connect/pick", { body: { pending, page: pages.json.pages[0].id } }) : null;
    return { start: s, url: new URL(s.json.url), state, callback: res, pending, pages, pick };
}

