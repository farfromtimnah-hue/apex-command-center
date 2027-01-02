// Shared fakes for the Post Scheduler tests (not a test itself: the name does not start with test-).
// A real in memory SQLite database with the REAL migrations, a fake R2 bucket with multipart upload,
// a FAKE Meta (graph.facebook.com and rupload.facebook.com), fake users. No network, no real token.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { handleBsSocialPosts } from "../worker/social-posts-routes.mjs";

export const here = (p) => new URL("../" + p, import.meta.url);
export const read = (p) => readFileSync(here(p), "utf8");

export const T0 = Date.parse("2026-12-29T15:00:00Z");   // 10:00 AM Eastern
export const MIN = 60000, HOUR = 3600000, DAY = 86400000;
export const IG_UID = { pt: "17841400000000001", en: "17841400000000002" };
export const FB_PAGE = { pt: "1111111111111111", en: "2222222222222222" };
export const TOKENS = { publish: "PUBLISH-TOKEN-FAKE-1", read: "READ-TOKEN-FAKE-2", page: "PAGE-TOKEN-FAKE-3", link: "LINK-SECRET-FAKE-4", app: "APP-SECRET-FAKE-5" };

// ---- console capture: tests scan every line for secrets -------------------------------------------
export const logged = [];
export const out = console.log.bind(console);
for (const k of ["log", "error", "warn", "info", "debug"]) { console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }; }

let fails = 0, passes = 0;
export const t = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passes++; } else { fails++; }
    out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
export const finish = () => { out("\n" + passes + " passed, " + fails + " failed"); process.exit(fails ? 1 : 0); };

// ---- the environment ---------------------------------------------------------------------------------
export function makeEnv(extra, opts) {
    const o = opts || {};
    const env_ = {};
    const raw = new DatabaseSync(":memory:");
    raw.exec(read("migrations/social_stats.sql"));
    raw.exec(read("migrations/social_meta_layer.sql"));
    if (!o.noScheduler) { raw.exec(read("migrations/social_scheduler.sql")); }
    if (!o.noScheduler && !o.noPostWindow) { raw.exec(read("migrations/social_scheduler_post_window.sql")); }
    if (!o.noScheduler && !o.noYoutubePosting) { raw.exec(read("migrations/social_youtube_posting.sql")); }
    if (!o.noScheduler && !o.noYoutubePosting && !o.noKidsColumn) { raw.exec(read("migrations/2027-01-02_youtube_made_for_kids.sql")); }
    if (!o.noScheduler && !o.noRhythm) { raw.exec(read("migrations/social_scheduler_rhythm.sql")); }
    if (!o.noScheduler && !o.noColumns) { raw.exec(read("migrations/social_post_file_names_and_cover.sql")); }
    raw.exec("CREATE TABLE users (email TEXT PRIMARY KEY, role TEXT, language TEXT)");
    raw.exec("INSERT INTO users VALUES ('alice@x.test','alice','pt'),('rafa@x.test','rafa','pt'),('nicole@x.test','developer','en'),('owner@x.test','client',NULL),('seller@x.test','seller','en')");
    raw.exec("UPDATE social_connection SET state = 'connected' WHERE network IN ('facebook','instagram')");
    raw.exec("UPDATE social_connection SET account_id = '" + FB_PAGE.pt + "' WHERE id = 'apex-facebook-pt'");
    raw.exec("UPDATE social_connection SET account_id = '" + FB_PAGE.en + "' WHERE id = 'apex-facebook-en'");
    raw.exec("UPDATE social_connection SET account_id = '" + IG_UID.pt + "', page_id = '" + FB_PAGE.pt + "' WHERE id = 'apex-instagram-pt'");
    raw.exec("UPDATE social_connection SET account_id = '" + IG_UID.en + "', page_id = '" + FB_PAGE.en + "' WHERE id = 'apex-instagram-en'");
    const files = new Map(), uploads = new Map();
    const bytesOf = (b) => (b instanceof Uint8Array ? b : b instanceof ArrayBuffer ? new Uint8Array(b) : new TextEncoder().encode(String(b)));
    const DB = {
        prepare(sql) {
            let binds = [];
            const stmt = {
                bind: (...b) => { binds = b.map((x) => { if (x === undefined) { throw new Error("D1 shim: undefined bound"); } return typeof x === "boolean" ? (x ? 1 : 0) : x; }); return stmt; },
                first: async () => raw.prepare(sql).get(...binds) || null,
                all: async () => ({ results: raw.prepare(sql).all(...binds).map((r) => Object.assign({}, r)) }),
                run: async () => { const r = raw.prepare(sql).run(...binds); return { success: true, meta: { changes: Number(r.changes), rows_written: Number(r.changes) } }; }
            };
            return stmt;
        },
        // D1 runs a batch as one transaction: if a statement fails, none of them is kept (Cloudflare D1 docs, "batch statements").
        batch: async (list) => { const res = []; raw.exec("BEGIN"); try { for (const s of list) { res.push(await s.run()); } raw.exec("COMMIT"); } catch (e) { raw.exec("ROLLBACK"); throw e; } return res; }
    };
    const ASSETS = {
        put: async (key, body, opt) => { files.set(key, { body: bytesOf(body), opt }); },
        get: async (key, opt) => {
            const f = files.get(key); if (!f) { return null; }
            if (f.virtual) {   // a large object that is never allocated: its bytes are generated piece by piece as a stream
                const off = opt && opt.range ? opt.range.offset : 0, len = opt && opt.range ? opt.range.length : f.size - off;
                env_.ranges.push({ key, offset: off, length: len, ranged: !!(opt && opt.range) });
                return { body: virtualStream(off, len), size: f.size, httpMetadata: {} };
            }
            let b = f.body;
            if (opt && opt.range) { b = b.slice(opt.range.offset, opt.range.offset + opt.range.length); }
            return { body: b, size: f.body.length, httpMetadata: (f.opt && f.opt.httpMetadata) || {}, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
        },
        head: async (key) => { const f = files.get(key); return f ? { size: f.virtual ? f.size : f.body.length } : null; },
        delete: async (key) => { (Array.isArray(key) ? key : [key]).forEach((k) => files.delete(k)); },
        createMultipartUpload: async (key, opt) => {
            const id = "up-" + (uploads.size + 1); uploads.set(id, { key, parts: new Map(), opt, aborted: false });
            return upl(id);
        },
        resumeMultipartUpload: (key, id) => { const u = uploads.get(id); if (!u || u.key !== key) { throw new Error("no such upload"); } return upl(id); }
    };
    function upl(id) {
        return {
            uploadId: id,
            uploadPart: async (n, body) => { const u = uploads.get(id); const b = bytesOf(body); u.parts.set(n, b); return { partNumber: n, etag: "etag-" + id + "-" + n }; },
            complete: async (parts) => {
                const u = uploads.get(id); const list = parts.slice().sort((a, b) => a.partNumber - b.partNumber);
                for (const p of list) { if (!u.parts.has(p.partNumber) || p.etag !== "etag-" + id + "-" + p.partNumber) { throw new Error("bad part"); } }
                const total = list.reduce((s, p) => s + u.parts.get(p.partNumber).length, 0); const all = new Uint8Array(total); let at = 0;
                for (const p of list) { all.set(u.parts.get(p.partNumber), at); at += u.parts.get(p.partNumber).length; }
                files.set(u.key, { body: all, opt: u.opt }); uploads.delete(id); return { key: u.key };
            },
            abort: async () => { uploads.delete(id); }
        };
    }
    env_.ranges = [];
    const putVirtual = (key, size) => { files.set(key, { virtual: true, size, opt: {} }); };
    return Object.assign(env_, { raw, DB, ASSETS, files, uploads, putVirtual, SOCIAL_PUBLISH_ENABLED: "1", HELP_LINK_SECRET: TOKENS.link, SOCIAL_META_PUBLISH_TOKEN: TOKENS.publish, SOCIAL_META_TOKEN: TOKENS.read }, extra || {});
}
// The byte at position i of a virtual object (so a test can check that the chunks add up to the file without holding it).
export const virtualByte = (i) => (i * 31 + 7) & 255;
function virtualStream(offset, length) {
    let at = 0;
    return new ReadableStream({
        pull(controller) {
            if (at >= length) { controller.close(); return; }
            const n = Math.min(1048576, length - at), b = new Uint8Array(n);
            for (let i = 0; i < n; i++) { b[i] = virtualByte(offset + at + i); }
            at += n; controller.enqueue(b);
        }
    });
}
export const rows = (env, sql, ...b) => env.raw.prepare(sql).all(...b).map((r) => Object.assign({}, r));
export const one = (env, sql, ...b) => rows(env, sql, ...b)[0];

// ---- fake files -----------------------------------------------------------------------------------------
export const jpegBytes = (n, w, h) => {
    const b = new Uint8Array(n || 4096); b.fill(7);
    // SOI, APP0-less, SOF0 with height and width, then padding; EOI at the end.
    const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, (h || 1350) >> 8, (h || 1350) & 255, (w || 1080) >> 8, (w || 1080) & 255, 0x03];
    head.forEach((x, i) => { b[i] = x; }); b[b.length - 2] = 0xff; b[b.length - 1] = 0xd9; return b;
};
export const pngBytes = () => { const b = new Uint8Array(2048); b.fill(3); [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((x, i) => { b[i] = x; }); return b; };
export const mp4Bytes = (n, brand) => { const b = new Uint8Array(n || 8192); b.fill(5); [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70].forEach((x, i) => { b[i] = x; }); Array.from(brand || "isom").forEach((c, i) => { b[8 + i] = c.charCodeAt(0); }); return b; };
export const exeBytes = () => { const b = new Uint8Array(512); b.fill(1); b[0] = 0x4d; b[1] = 0x5a; return b; };

// ---- a fake Meta ---------------------------------------------------------------------------------------------
export function platform() {
    const p = { calls: [], n: 0, containerStatus: {}, recent: [], failures: [], pageTasks: ["CREATE_CONTENT", "MANAGE", "MODERATE"], quota: { usage: 0, total: 100 }, videoStatus: "ready" };
    const reply = (body, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => body, headers: { get: () => null } });
    p.failOn = (re, how, times) => { p.failures.push({ re, how, times: times === undefined ? 1 : times }); };
    p.deps = {
        fetch: async (url, o) => {
            const u = new URL(url);
            const call = { url: String(url), host: u.hostname, path: u.pathname.replace(/^\/v\d+\.\d+/, ""), method: (o && o.method) || "GET", auth: o && o.headers && (o.headers.Authorization || o.headers.authorization), headers: (o && o.headers) || {}, body: o && o.body ? JSON.parse(o.body) : null, query: Object.fromEntries(u.searchParams) };
            p.calls.push(call);
            for (const f of p.failures) {
                if (f.times !== 0 && f.re.test(call.method + " " + call.path)) {
                    f.times--;
                    if (f.how === "throw") { throw new Error("network down"); }
                    return reply(f.how.body, f.how.status || 400);
                }
            }
            if (u.hostname === "rupload.facebook.com") { return reply({ success: true }); }
            if (u.hostname !== "graph.facebook.com") { return reply({ error: { code: 100 } }, 400); }
            const path = call.path;
            if (path === "/me/accounts") {
                if (call.auth !== "Bearer " + TOKENS.read && call.auth !== "Bearer " + TOKENS.publish) { return reply({ error: { code: 190, message: "bad token" } }, 400); }
                return reply({ data: [{ id: FB_PAGE.pt, name: "Apex Business System", access_token: TOKENS.page, tasks: p.pageTasks }, { id: FB_PAGE.en, name: "Apex Business Systems", access_token: TOKENS.page, tasks: p.pageTasks }] });
            }
            let m;
            if ((m = /^\/(\d+)\/media$/.exec(path)) && call.method === "POST") { p.n++; return reply({ id: "cont-" + p.n }); }
            if ((m = /^\/(\d+)\/media$/.exec(path)) && call.method === "GET") { return reply({ data: p.recent }); }
            if (/^\/cont-\d+$/.test(path)) { return reply({ status_code: p.containerStatus[path.slice(1)] || "FINISHED" }); }
            if (/\/content_publishing_limit$/.test(path)) { return reply({ data: [{ quota_usage: p.quota.usage, config: { quota_total: p.quota.total } }] }); }
            if (/\/media_publish$/.test(path)) { p.n++; return reply({ id: "media-" + p.n }); }
            if (/^\/media-\d+$/.test(path)) { return reply({ permalink: "https://www.instagram.com/p/FAKE" + path.slice(7) + "/" }); }
            if (/\/feed$/.test(path)) { p.n++; return reply({ id: FB_PAGE.pt + "_" + p.n }); }
            if (/\/photos$/.test(path)) { p.n++; return reply({ id: "photo-" + p.n, post_id: FB_PAGE.pt + "_" + p.n }); }
            if (/\/video_reels$/.test(path)) {
                if (call.body && call.body.upload_phase === "start") { p.n++; return reply({ video_id: "vid-" + p.n, upload_url: "https://rupload.facebook.com/video-upload/v27.0/vid-" + p.n }); }
                if (call.body && call.body.upload_phase === "finish") { p.finished = p.finished || {}; p.finished[call.body.video_id] = true; }
                return reply({ success: true });
            }
            if (/^\/vid-\d+$/.test(path)) {
                const st = { video_status: p.videoStatus };
                if (p.videoStatus === "upload_complete") { st.uploading_phase = { status: "completed" }; st.processing_phase = { status: "not_started" }; st.publishing_phase = { status: "not_started" }; }
                if (p.finished && p.finished[path.slice(1)] && !p.neverPublishes) { st.publishing_phase = { status: "completed", publish_status: "published" }; }
                return reply({ status: st });
            }
            if (/\/published_posts$/.test(path)) { return reply({ data: p.recent }); }
            return reply({ error: { code: 100, message: "unknown fake path " + path } }, 400);
        }
    };
    p.deps.open = async (env, s) => String(s).replace(/^sealed:/, "");
    p.deps.seal = async (env, s) => "sealed:" + s;
    p.deps.appSecret = TOKENS.app;
    return p;
}

// ---- routes -----------------------------------------------------------------------------------------------------------
export const STAFF = { alice: "alice@x.test", rafa: "rafa@x.test", nicole: "nicole@x.test" };
export function routeDeps(env, extra) {
    const hdr = { "Content-Type": "application/json" };
    const resp = (body, status) => new Response(JSON.stringify(body), { status: status || 200, headers: hdr });
    return Object.assign({
        now: () => T0,
        authenticate: async (req) => { const e = req.headers.get("X-Test-User"); if (!e) { return null; } const r = env.raw.prepare("SELECT email, role FROM users WHERE email = ?").get(e); return r ? { email: r.email, role: r.role } : null; },
        bsIsStaff: (u) => !!u && ["alice", "rafa", "developer"].includes(u.role),
        jsonOk: (d) => resp(d, 200),
        jsonErr: (m, s) => resp({ error: m }, s || 400),
        jsonErr2: (pt, en, s, x) => resp(Object.assign({ error: en, error_pt: pt, error_en: en }, x || {}), s || 400),
        actorName: (u) => u.email,
        cors: {},
        linkSecret: env.HELP_LINK_SECRET, mediaOrigin: "https://api.x.test"
    }, extra || {});
}
// call(env, "create", { user, body, query, raw, n, id })
const METHOD = { list: "GET", "media-file": "GET" };
export async function call(env, action, o) {
    const x = o || {};
    const method = x.method || METHOD[action] || "POST";
    const url = "https://api.x.test/api/bs/social/posts" + (x.query ? "?" + new URLSearchParams(x.query).toString() : "");
    const headers = {}; if (x.user !== null) { headers["X-Test-User"] = x.user || STAFF.nicole; }
    let body;
    if (x.raw) { body = x.raw; headers["Content-Type"] = "application/octet-stream"; } else if (x.body !== undefined && method !== "GET") { body = JSON.stringify(x.body); headers["Content-Type"] = "application/json"; }
    const req = new Request(url, { method, headers, body });
    const deps = routeDeps(env, x.deps);
    const res = await handleBsSocialPosts(req, env, action, deps, x.extra);
    let json = null; try { json = await res.clone().json(); } catch (e) { json = null; }
    return { status: res.status, json, res };
}

// A finished upload through the real routes. Returns the media id.
export async function upload(env, bytes, o) {
    const x = o || {};
    const s = await call(env, "media-start", { user: x.user, body: { bytes: bytes.length, parts: 1 } });
    if (s.status !== 200) { return { error: s }; }
    const id = s.json.media_id;
    const p = await call(env, "media-part", { user: x.user, query: { id, n: "1" }, raw: bytes });
    if (p.status !== 200) { return { error: p, id }; }
    const f = await call(env, "media-finish", { user: x.user, body: { media_id: id, parts: [p.json.part] } });
    if (f.status !== 200) { return { error: f, id }; }
    return { id, media: f.json.media };
}

// Eastern wall clock text "YYYY-MM-DD HH:MM" (24 hour) for a UTC time, the way the page sends it.
export function localOf(ms) {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    const g = {}; f.formatToParts(new Date(ms)).forEach((x) => { g[x.type] = x.value; });
    return g.year + "-" + g.month + "-" + g.day + " " + g.hour + ":" + g.minute;
}
// A scheduled item through the real routes. Returns {item, group}.
export async function scheduled(env, o) {
    const x = o || {};
    const media = x.media === undefined ? [] : x.media;
    const slot = x.slot || T0 + 2 * HOUR;
    const created = await call(env, "create", { user: x.user, body: { title: "t", scheduled_local: localOf(slot), items: [{ connection_id: x.connection || "apex-instagram-en", format: x.format || "ig_image", caption: x.caption === undefined ? "Hello Apex" : x.caption, media_ids: media, alt_texts: media.map(() => "") }] } });
    if (created.status !== 200) { return { error: created }; }
    const item = created.json.items[0];
    const sch = await call(env, "schedule", { user: x.user, body: { item_id: item.id } });
    if (sch.status !== 200) { return { error: sch, item }; }
    return { item: one(env, "SELECT * FROM sched_item WHERE id = ?", item.id), group: created.json.group_id };
}
export async function enable(env, connection, on) {
    return await call(env, "account", { body: { connection_id: connection, posting_enabled: on !== false } });
}
export const secretsScan = (list, extra) => {
    const bad = Object.values(TOKENS).concat(extra || []);
    return list.filter((line) => bad.some((s) => line.includes(s)));
};
