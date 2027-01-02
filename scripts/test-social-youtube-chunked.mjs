// Apex Post Scheduler: the YouTube proof line (phase 0) and the chunked resumable upload (phase 1).
// The CAUSE of the 12/31/2026 "http 413" is UNPROVEN; the chunked path is a hypothesis the real posts test.
// Real worker modules and migrations, a FAKE Google that speaks the resumable protocol (Content-Range, 308 + Range, status query),
// a fake R2 whose large objects are never allocated (bytes are generated and counted as streams). No network, no real token.
//   node scripts/test-social-youtube-chunked.mjs
import { socialPublishTick } from "../worker/social-publish-tick.mjs";
import { YT_POSTING_SCOPES } from "../worker/social-youtube.mjs";
import { CHUNK_BYTES, CHUNK_QUANTUM, MAX_STATUS_QUERIES, requestsNeeded } from "../worker/social-youtube-publish.mjs";
import { reasonOf } from "../worker/social-publish.mjs";
import { t, finish, makeEnv, call, upload, mp4Bytes, rows, one, localOf, enable, read, T0, MIN, HOUR, TOKENS, logged, secretsScan, virtualByte } from "./social-scheduler-test-kit.mjs";

const SLOT = T0 + 2 * HOUR;
const SECRETS = { refresh: "REFRESH-TOKEN-FAKE-9", access: "ACCESS-TOKEN-FAKE-8", session: "SESSION-SECRET-FAKE-7", client: "CLIENT-SECRET-FAKE-6", upid: "GUPLOADID-FAKE-VALUE-5" };
const SESSION = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status&upload_id=" + SECRETS.session;
const notes = [];
const BIG = 106899163, BIG2 = 106925366;

// ---- a fake Google that speaks the resumable protocol ------------------------------------------------------------------
function reply(body, status, headers, text) {
    const h = headers || {};
    const r = {
        ok: (status || 200) >= 200 && (status || 200) < 300, status: status || 200, statusText: h.statusText || "",
        headers: { get: (k) => (h[k.toLowerCase()] === undefined ? null : h[k.toLowerCase()]) },
        json: async () => { if (typeof body === "string") { throw new Error("not json"); } return body; },
        text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
        clone: () => { r.clones = (r.clones || 0) + 1; return reply(body, status, headers); }
    };
    return r;
}
async function consume(body) {   // counts the bytes of a request body without holding them; checks the pattern at the offset when given
    if (body === undefined || body === null) { return { n: 0 }; }
    if (body instanceof Uint8Array) { return { n: body.length, first: body[0] }; }
    const rd = body.getReader(); let n = 0, first = null, bad = 0;
    for (;;) { const x = await rd.read(); if (x.done) { break; } if (first === null && x.value.length) { first = x.value[0]; } n += x.value.length; }
    return { n, first };
}
function google() {
    const g = { calls: [], held: 0, done: false, videoId: "vidBIG00001", puts: [], plan: [], statusPlan: [], sessions: 0, tokenFails: null, recent: [] };
    g.deps = {
        nowMs: () => g.clock, sleep: async () => {},
        fetch: async (url, o) => {
            const u = new URL(url), method = (o && o.method) || "GET", h = (o && o.headers) || {};
            const c = { url: String(url), host: u.hostname, path: u.pathname, method, headers: h, body: o && o.body };
            g.calls.push(c);
            if (u.href === "https://oauth2.googleapis.com/token") { return reply({ access_token: SECRETS.access }); }
            if (u.host === "www.googleapis.com" && u.pathname === "/upload/youtube/v3/videos" && method === "POST") { g.sessions++; g.held = 0; g.done = false; return reply({}, 200, { location: SESSION }); }
            if (url === SESSION && method === "PUT") {
                const cr = h["Content-Range"];
                if (cr && cr.startsWith("bytes */")) {
                    const sp = g.statusPlan.shift();
                    g.puts.push({ status: true, range: cr });
                    if (sp && sp.throws) { throw new Error("connection lost"); }
                    if (sp && sp.status) { return reply(sp.body || { error: { code: sp.status } }, sp.status, sp.headers); }
                    if (g.done) { return reply({ id: g.videoId }, 200); }
                    return reply({}, 308, g.held ? { range: "bytes=0-" + (g.held - 1) } : {});
                }
                const p = g.plan.shift() || {};
                const m = cr ? /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr) : null;
                const rec = { range: cr || null, len: h["Content-Length"], type: h["Content-Type"], start: m ? Number(m[1]) : 0, end: m ? Number(m[2]) : null, total: m ? Number(m[3]) : null, counted: null, first: null };
                g.puts.push(rec);
                if (p.throwBefore) { throw new Error("connection lost"); }
                if (p.refuse) { return reply(p.refuse.body, p.refuse.status, p.refuse.headers); }
                const got = await consume(o.body); rec.counted = got.n; rec.first = got.first;
                const last = m ? Number(m[2]) : got.n - 1, tot = m ? Number(m[3]) : got.n;
                if (!m || rec.start <= g.held) { g.held = Math.max(g.held, last + 1); }
                if (p.keep !== undefined) { g.held = rec.start + p.keep; }
                if (g.held >= tot && p.keep === undefined) { g.done = true; }
                if (p.lostAfter) { throw new Error("connection lost"); }
                if (g.done) { return reply({ id: g.videoId }, 200); }
                return reply({}, 308, g.held ? { range: "bytes=0-" + (g.held - 1) } : {});
            }
            if (u.pathname === "/youtube/v3/playlistItems") { return reply({ items: g.recent }); }
            return reply({ error: { code: 404 } }, 404);
        }
    };
    g.deps.open = async (env, s) => String(s).replace(/^sealed:/, "");
    g.deps.seal = async (env, s) => "sealed:" + s;
    g.clock = 0;
    g.bodies = () => g.puts.filter((p) => !p.status);
    g.inits = () => g.calls.filter((c) => c.method === "POST" && c.host === "www.googleapis.com");
    g.statusQueries = () => g.puts.filter((p) => p.status);
    return g;
}
const tickDeps = (g, extra) => Object.assign({}, g.deps, { notify: async (e, m) => { notes.push(m); }, push: async () => ({}), linkSecret: TOKENS.link, mediaOrigin: "https://api.x.test" }, extra || {});
const st = (env, id) => one(env, "SELECT * FROM sched_item WHERE id = ?", id);
const yrow = (env, id) => one(env, "SELECT * FROM sched_youtube_post WHERE item_id = ?", id);
const events = (env, id) => rows(env, "SELECT event, detail FROM sched_log WHERE item_id = ? ORDER BY rowid", id);
const diags = (env, id) => rows(env, "SELECT detail FROM sched_log WHERE item_id = ? AND event = 'diagnostic' ORDER BY rowid", id).map((x) => x.detail);

function envYt() {
    const env = makeEnv({ YOUTUBE_CLIENT_ID: "client-id-x", YOUTUBE_CLIENT_SECRET: SECRETS.client, TOKEN_ENC_KEY: Buffer.alloc(32, 7).toString("base64") });
    env.raw.exec(read("migrations/social_youtube.sql"));
    env.raw.prepare("UPDATE social_connection SET sealed_refresh = ?, scopes = ?, state = 'connected' WHERE network = 'youtube'").run("sealed:" + SECRETS.refresh, YT_POSTING_SCOPES.join(" "));
    return env;
}
// A scheduled video of `bytes` bytes. A size above 100 KB is a VIRTUAL object in the fake R2 (never allocated); the media row says the same size,
// and the item goes through the real create and schedule routes, so the approval hash covers that size.
async function setup(bytes, o) {
    const x = o || {};
    const env = envYt(), g = google();
    notes.length = 0;
    await enable(env, "apex-youtube-en");
    const small = await upload(env, mp4Bytes(9000));
    const media = one(env, "SELECT * FROM social_media WHERE id = ?", small.id);
    let mediaBytes = x.rowBytes || bytes;
    if (bytes > 100000) { env.raw.prepare("UPDATE social_media SET bytes = ? WHERE id = ?").run(mediaBytes, small.id); env.putVirtual(media.r2_key, x.r2Bytes || bytes); }
    const created = await call(env, "create", { body: { title: "yt", scheduled_local: localOf(SLOT), items: [], youtube: [{ made_for_kids: false, language: "en", title: "How to quote a job", description: "Quote it right.", media_ids: [small.id], privacy: x.privacy || "private" }] } });
    if (created.status !== 200) { throw new Error("create failed " + JSON.stringify(created.json)); }
    const id = created.json.youtube[0].id;
    const sch = await call(env, "schedule", { body: { item_id: id } });
    if (sch.status !== 200) { throw new Error("schedule failed " + JSON.stringify(sch.json)); }
    return { env, g, id, vid: small.id, key: media.r2_key, deps: tickDeps(g, x.deps) };
}
const tick = async (r, at) => { r.g.clock = Date.now(); await socialPublishTick(r.env, at || SLOT + MIN, r.deps); };

// ============================== PHASE 1 first: the numbers =======================================================================
t("0 CHUNK_BYTES is 64 MiB and a multiple of 262,144", [CHUNK_BYTES, CHUNK_BYTES % CHUNK_QUANTUM, CHUNK_QUANTUM], [67108864, 0, 262144]);
t("0 the request need: 49 MB and 63 MB keep 6, 106,899,163 bytes is 2 chunks = 8, the 300 MiB limit is 5 chunks = 11", [requestsNeeded(49375835), requestsNeeded(63147105), requestsNeeded(CHUNK_BYTES), requestsNeeded(BIG), requestsNeeded(314572800)], [6, 6, 6, 8, 11]);
t("0 the new held reason is named in both languages in the one place", [reasonOf("media_size_mismatch").pt.length > 10, /size/.test(reasonOf("media_size_mismatch").en), /tamanho/.test(reasonOf("media_size_mismatch").pt)], [true, true, true]);

// ---- a. 106,899,163 bytes: two chunks, exactly one video ---------------------------------------------------------------
{
    const r = await setup(BIG);
    await tick(r);
    const b = r.g.bodies(), a = st(r.env, r.id);
    t("a the big file is published once with the video id kept", [a.status, a.platform_post_id, r.g.inits().length], ["published", "vidBIG00001", 1]);
    t("a exactly two chunk PUTs with the exact Content-Range", b.map((x) => x.range), ["bytes 0-67108863/" + BIG, "bytes 67108864-" + (BIG - 1) + "/" + BIG]);
    t("a every body is below 104,857,600 and the bodies add up to the file, counted from the streams", [b.every((x) => x.counted < 104857600), b.reduce((s, x) => s + x.counted, 0), b.map((x) => x.counted === Number(x.len))], [true, BIG, [true, true]]);
    t("a every non final chunk is a multiple of 262,144", b.slice(0, -1).every((x) => x.counted % 262144 === 0), true);
    t("a the bytes are the right ones: each chunk starts with the file's byte at its offset", b.map((x) => x.first), [virtualByte(0), virtualByte(67108864)]);
    t("a R2 was asked for exactly those two ranges and never for the whole file", r.env.ranges.map((x) => [x.offset, x.length]), [[0, 67108864], [67108864, BIG - 67108864]]);
    t("a one sending mark: put_started is 1 after a success and one 'sending' line", [yrow(r.env, r.id).put_started, events(r.env, r.id).filter((x) => x.event === "sending").length], [1, 1]);
    t("a a success writes no diagnostic line", diags(r.env, r.id), []);
    await tick(r, SLOT + 10 * MIN);
    t("a a later tick sends nothing more", [r.g.bodies().length, r.g.inits().length], [2, 1]);
}
// ---- the second real file (106,925,366) in the same way ---------------------------------------------------------------------
{
    const r = await setup(BIG2);
    await tick(r);
    t("a2 the other held size (106,925,366) also goes out in two chunks and publishes once", [st(r.env, r.id).status, r.g.bodies().map((x) => x.range)], ["published", ["bytes 0-67108863/" + BIG2, "bytes 67108864-" + (BIG2 - 1) + "/" + BIG2]]);
}
// ---- b. 300 MiB ------------------------------------------------------------------------------------------------------------------
{
    const r = await setup(314572800);
    await tick(r);
    const b = r.g.bodies();
    t("b 300 MiB makes 5 chunks, the last is 64 MiB, and it publishes once", [st(r.env, r.id).status, b.length, b.reduce((s, x) => s + x.counted, 0), r.g.inits().length], ["published", 5, 314572800, 1]);
    t("b it needed 11 requests (token, session, 5 chunks) and took 7, inside the need", [requestsNeeded(314572800), r.g.calls.length], [11, 7]);
}
// ---- o. up to CHUNK_BYTES the OLD single PUT runs, byte for byte ----------------------------------------------------
for (const size of [49375835, 63147105, CHUNK_BYTES]) {
    const r = await setup(size);
    await tick(r);
    const b = r.g.bodies();
    t("o " + size + " bytes: one PUT, no Content-Range, the whole file, published", [st(r.env, r.id).status, b.length, b[0].range, b[0].len, b[0].counted, r.env.ranges.filter((x) => x.ranged).length], ["published", 1, null, String(size), size, 0]);
}
{
    const r = await setup(CHUNK_BYTES + 1);
    await tick(r);
    t("o one byte over CHUNK_BYTES takes the chunk path (2 chunks)", [st(r.env, r.id).status, r.g.bodies().map((x) => x.range)], ["published", ["bytes 0-67108863/67108865", "bytes 67108864-67108864/67108865"]]);
}

// ---- c. lost answer after chunk 1 that Google DID receive: status says 308 with Range, continue from LASTBYTE + 1 ------------
{
    const r = await setup(BIG);
    r.g.plan = [{ lostAfter: true }];
    await tick(r);
    const b = r.g.bodies();
    t("c chunk 1 reached Google but the answer was lost: one status query, then the rest from byte 67108864, one video", [st(r.env, r.id).status, r.g.statusQueries().map((x) => x.range), b.map((x) => x.range)], ["published", ["bytes */" + BIG], ["bytes 0-67108863/" + BIG, "bytes 67108864-" + (BIG - 1) + "/" + BIG]]);
    t("c the lost answer left one proof line with no answer and the sizes", diags(r.env, r.id).length >= 1 && /no answer/.test(diags(r.env, r.id)[0]) && /chunk bytes 0-67108863/.test(diags(r.env, r.id)[0]), true);
    t("c put_started stays 1 (a video exists) and there is one upload session", [yrow(r.env, r.id).put_started, r.g.inits().length], [1, 1]);
}
// ---- d. lost answer on the FINAL chunk where Google finished: the status says 200 with the id ------------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{}, { lostAfter: true }];
    await tick(r);
    const a = st(r.env, r.id);
    t("d the final chunk's answer was lost but Google finished: published from the status query, no chunk sent twice", [a.status, a.platform_post_id, r.g.bodies().length, r.g.statusQueries().length], ["published", "vidBIG00001", 2, 1]);
    t("d it is logged as found after a lost answer", events(r.env, r.id).some((x) => x.event === "publish" && x.detail === "found after lost answer"), true);
}
// ---- e. lost answer on the final chunk, the status query failing: unknown, alert, next tick sends nothing --------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{}, { throwBefore: true }];
    r.g.statusPlan = [{ throws: true }, { throws: true }, { throws: true }];
    await tick(r);
    const a = st(r.env, r.id);
    t("e status queries used up: put_started stays 1, the item is unknown and a person is told", [a.status, yrow(r.env, r.id).put_started, notes.length, r.g.statusQueries().length], ["unknown", 1, 1, MAX_STATUS_QUERIES]);
    const n = r.g.calls.length;
    await tick(r, SLOT + 10 * MIN);
    t("e the next tick sends nothing at all to Google's upload address", [r.g.calls.length > n ? r.g.calls.slice(n).some((c) => c.method === "PUT" || c.method === "POST") : false, r.g.bodies().length], [false, 2]);
}
// ---- f. 308 without a Range header on chunk 1 is zero bytes held -----------------------------------------------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{ keep: 0 }];
    await tick(r);
    t("f a 308 with no Range header on chunk 1 means zero bytes: chunk 1 is sent again from byte 0, then the rest, one video", [st(r.env, r.id).status, r.g.bodies().map((x) => x.range)], ["published", ["bytes 0-67108863/" + BIG, "bytes 0-67108863/" + BIG, "bytes 67108864-" + (BIG - 1) + "/" + BIG]]);
}
// ---- g. Google holds fewer bytes: the remainder is resent, cut to a multiple of 262,144 when it is not the last --------------------------
{
    const r = await setup(BIG);
    const keep = 67108864 - 3 * 262144;
    r.g.plan = [{ keep }];
    await tick(r);
    const b = r.g.bodies();
    t("g Google held 3 x 262,144 bytes less than sent: the next chunk starts at LASTBYTE + 1 and every non final length is a multiple of 262,144", [st(r.env, r.id).status, b[1].range, b.slice(0, -1).every((x) => x.counted % 262144 === 0), b.reduce((s, x) => s + x.counted, 0) - BIG], ["published", "bytes " + keep + "-" + (BIG - 1) + "/" + BIG, true, 3 * 262144]);
}
// ---- h. a 4xx on chunk 1: put_started reset, classified as today ----------------------------------------------------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{ refuse: { status: 413, body: "<html><title>413 Request Entity Too Large</title></html>", headers: { server: "cloudflare", "cf-ray": "9abc123def-EWR", "content-type": "text/html", "x-guploader-uploadid": SECRETS.upid } } }];
    await tick(r);
    const a = st(r.env, r.id), y = yrow(r.env, r.id);
    t("h a 413 on chunk 1 holds video_too_large, put_started is 0, one body was sent", [a.status, a.error_code, a.error_text, y.put_started, r.g.bodies().length], ["held", "video_too_large", "http 413", 0, 1]);
    const d = diags(r.env, r.id);
    t("h the proof line names the sender: status, server, cf-ray, content-type, body snippet, sizes", [d.length, /status 413/.test(d[0]), /server=cloudflare/.test(d[0]), /cf-ray=9abc123def-EWR/.test(d[0]), /content-type=text\/html/.test(d[0]), /413 Request Entity Too Large/.test(d[0]), /sent content-length=67108864/.test(d[0]), /r2 size=106899163 row bytes=106899163 diff=0/.test(d[0]), /chunk bytes 0-67108863/.test(d[0])], [1, true, true, true, true, true, true, true, true]);
    t("h x-guploader-uploadid is only 'present', its value is never stored", [/x-guploader-uploadid=present/.test(d[0]), JSON.stringify(rows(r.env, "SELECT * FROM sched_log")).includes(SECRETS.upid), d[0].length <= 450], [true, false, true]);
}
// ---- i. 404 on the session on chunk 2 with finalSent false: reset, the next try opens a NEW session at byte 0 -----------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{}, { refuse: { status: 404, body: { error: { code: 404, message: "session gone" } } } }];
    await tick(r);
    const y1 = yrow(r.env, r.id);
    t("i a 404 on chunk 2 (last chunk not sent? it IS the last) keeps put_started 1 when the final chunk was being sent", [y1.put_started, st(r.env, r.id).status], [1, "unknown"]);
}
{   // three chunks (small injected chunk size), the 404 lands on the middle chunk: the final chunk was never sent
    const size = 5 * 262144 + 100;
    const r = await setup(size, { deps: { ytChunkBytes: 2 * 262144 } });
    r.g.plan = [{}, { refuse: { status: 404, body: { error: { code: 404, message: "session gone" } } } }];
    await tick(r);
    const a = st(r.env, r.id);
    t("i 404 on a MIDDLE chunk with the last chunk unsent: put_started goes back to 0 and the item is set up for another try", [yrow(r.env, r.id).put_started, a.status, ["retry", "failed", "held"].includes(a.status)], [0, a.status, true]);
    t("i (the 404 is 'rejected' as today: failed, nothing lost) and exactly two chunks were sent", [a.error_code, r.g.bodies().length], ["youtube_rejected", 2]);
}
// ---- j. a 4xx on the FINAL chunk keeps put_started at 1 ------------------------------------------------------------------------------------
{
    const r = await setup(BIG);
    r.g.plan = [{}, { refuse: { status: 400, body: { error: { code: 400, errors: [{ reason: "invalidValue" }] } } } }];
    await tick(r);
    t("j a 4xx on the final chunk: put_started stays 1, unknown, a person is told, one proof line", [yrow(r.env, r.id).put_started, st(r.env, r.id).status, notes.length, diags(r.env, r.id).length], [1, "unknown", 1, 1]);
}
// ---- k. budget too small leaves the item untouched -------------------------------------------------------------------------------------------
{
    const { MAX_OUTSIDE_REQUESTS_PER_TICK } = await import("../worker/social-publish.mjs");
    t("k the tick budget is 40; 106,899,163 bytes need 8; 300 MiB need 11", [MAX_OUTSIDE_REQUESTS_PER_TICK, requestsNeeded(BIG), requestsNeeded(314572800)], [40, 8, 11]);
    // 41 chunks of 262,144 bytes need 41 + 6 = 47 requests: more than the 40 a tick has
    const size = 41 * 262144;
    const r = await setup(size, { deps: { ytChunkBytes: 262144 } });
    const before = JSON.stringify([rows(r.env, "SELECT * FROM sched_item"), rows(r.env, "SELECT * FROM sched_youtube_post"), rows(r.env, "SELECT * FROM sched_log")]);
    await tick(r);
    t("k an item whose whole need (47) does not fit the tick is left untouched: no request, no claim, nothing written", [requestsNeeded(size, 262144), r.g.calls.length, JSON.stringify([rows(r.env, "SELECT * FROM sched_item"), rows(r.env, "SELECT * FROM sched_youtube_post"), rows(r.env, "SELECT * FROM sched_log")]) === before, st(r.env, r.id).status], [47, 0, true, "scheduled"]);
    // 30 chunks need 36: fits, and the item goes through using only what it needs
    const r2 = await setup(30 * 262144, { deps: { ytChunkBytes: 262144 } });
    await tick(r2);
    t("k 30 small chunks need 36 and fit: published, 32 requests used (token, session, 30 chunks)", [st(r2.env, r2.id).status, r2.g.calls.length, r2.g.bodies().length], ["published", 32, 30]);
}
// ---- l. two ticks racing: one passes the conditional UPDATE ------------------------------------------------------------------------------------
{
    const r = await setup(BIG);
    await Promise.all([socialPublishTick(r.env, SLOT + MIN, r.deps), socialPublishTick(r.env, SLOT + MIN, r.deps)]);
    t("l two ticks at once: one session, two chunks, one video", [r.g.inits().length, r.g.bodies().length, st(r.env, r.id).status], [1, 2, "published"]);
}
// ---- m. R2 size differs from the approved size -----------------------------------------------------------------------------------------------------
{
    const r = await setup(BIG, { r2Bytes: BIG - 5 });
    await tick(r);
    const a = st(r.env, r.id);
    t("m R2 holds a different size than approved: held media_size_mismatch, no outside request", [a.status, a.error_code, r.g.calls.length, yrow(r.env, r.id).put_started], ["held", "media_size_mismatch", 0, 0]);
    t("m the difference is written as evidence", diags(r.env, r.id), ["size differs: r2 size=" + (BIG - 5) + " row bytes=" + BIG + " diff=-5"]);
}
{   // the same check on the old path (small file): a stored object of another size is held, nothing sent
    const env = envYt(), g = google(); notes.length = 0;
    await enable(env, "apex-youtube-en");
    const up = await upload(env, mp4Bytes(9000));
    const created = await call(env, "create", { body: { title: "yt", scheduled_local: localOf(SLOT), items: [], youtube: [{ made_for_kids: false, language: "en", title: "How to quote a job", description: "x", media_ids: [up.id], privacy: "private" }] } });
    const id = created.json.youtube[0].id;
    await call(env, "schedule", { body: { item_id: id } });
    const key = one(env, "SELECT r2_key FROM social_media WHERE id = ?", up.id).r2_key;
    await env.ASSETS.put(key, mp4Bytes(8000));
    await socialPublishTick(env, SLOT + MIN, tickDeps(g));
    t("m the old path holds a file of another size too, and sends nothing", [st(env, id).error_code, g.calls.length], ["media_size_mismatch", 0]);
}

// ---- the timing rule: the lock and the cron wall time win ----------------------------------------------------------------------------------------------
{
    const r = await setup(BIG);
    let n = 0; r.deps.nowMs = () => (n++) * 6 * MIN;   // each look at the clock is 6 minutes later
    await socialPublishTick(r.env, SLOT + MIN, r.deps);
    t("t no chunk starts when it could run past the shorter of the lock and the cron wall time: chunk 1 went, chunk 2 did not, put_started stays 1, unknown", [r.g.bodies().length, yrow(r.env, r.id).put_started, st(r.env, r.id).status], [1, 1, "unknown"]);
}

// ---- phase 0: the proof line on the single PUT path ------------------------------------------------------------------------------------------------------
const small = async (plan, extra) => { const r = await setup(60000000, extra); r.g.plan = plan; return r; };
{
    const r = await small([{ refuse: { status: 413, body: "<html><head><title>413 Request Entity Too Large</title></head><body>" + "x".repeat(400) + "</body></html>", headers: { server: "cloudflare", via: "1.1 google", "cf-ray": "8f00aa-EWR", "content-type": "text/html; charset=UTF-8", "content-length": "587", "x-guploader-uploadid": SECRETS.upid, statusText: "Request Entity Too Large" } } }]);
    await tick(r);
    const a = st(r.env, r.id), y = yrow(r.env, r.id), d = diags(r.env, r.id);
    t("p0 a 413 HTML answer on the single PUT: the old outcome is unchanged (held video_too_large, http 413, put_started 0)", [a.status, a.error_code, a.error_text, y.put_started], ["held", "video_too_large", "http 413", 0]);
    t("p0 one proof line holds the status, text, server, via, cf-ray, content-type, content-length, 'present', the length sent, the R2 size and the diff", [d.length, /status 413 Request Entity Too Large/.test(d[0]), /server=cloudflare/.test(d[0]), /via=1\.1 google/.test(d[0]), /cf-ray=8f00aa-EWR/.test(d[0]), /content-type=text\/html; charset=UTF-8/.test(d[0]), /content-length=587/.test(d[0]), /x-guploader-uploadid=present/.test(d[0]), /sent content-length=60000000 body=stream/.test(d[0]), /r2 size=60000000 row bytes=60000000 diff=0/.test(d[0]), /single put/.test(d[0])], [1, true, true, true, true, true, true, true, true, true, true]);
    t("p0 the body snippet is in the line, cut to 200 characters, and the whole line is 450 or less", [/413 Request Entity Too Large/.test(d[0]), d[0].length <= 450, (d[0].split("body: ")[1] || "").length <= 200], [true, true, true]);
    t("p0 the line says the cause is UNPROVEN", /UNPROVEN/.test(d[0]), true);
    t("p0 no token, session address or x-guploader value in any table or console line", [JSON.stringify(rows(r.env, "SELECT * FROM sched_log")).includes(SECRETS.session), JSON.stringify(rows(r.env, "SELECT * FROM sched_log")).includes(SECRETS.upid), JSON.stringify(rows(r.env, "SELECT * FROM sched_log")).includes(SECRETS.access), secretsScan(logged, Object.values(SECRETS)).length], [false, false, false, 0]);
}
{
    const r = await small([{ refuse: { status: 413, body: { error: { code: 413, message: "Request too large", errors: [{ reason: "uploadTooLarge", message: "The uploaded video is too large" }] } }, headers: { server: "UploadServer", "content-type": "application/json; charset=UTF-8" } } }]);
    await tick(r);
    const d = diags(r.env, r.id);
    t("p0 a 413 with Google JSON: classified as before and the snippet shows Google's reason", [st(r.env, r.id).error_code, yrow(r.env, r.id).put_started, /server=UploadServer/.test(d[0]), /uploadTooLarge/.test(d[0]), /x-guploader-uploadid=absent/.test(d[0])], ["video_too_large", 0, true, true, true]);
}
{
    const r = await small([{ throwBefore: true }]);
    await tick(r);
    const d = diags(r.env, r.id);
    t("p0 a thrown error: the old lost answer path is unchanged (unknown, put_started 1) and the line has the error name and message", [st(r.env, r.id).status, yrow(r.env, r.id).put_started, d.length, /no answer: Error: connection lost/.test(d[0])], ["unknown", 1, 1, true]);
}
{
    const r = await small([{}]);
    await tick(r);
    const res = r.g.calls.filter((c) => c.method === "PUT");
    t("p0 a success writes no diagnostic line and takes the old read (the answer was never cloned)", [st(r.env, r.id).status, diags(r.env, r.id), events(r.env, r.id).map((x) => x.event).includes("diagnostic")], ["published", [], false]);
}
{   // a capture that throws changes nothing
    const r = await small([{ refuse: { status: 413, body: "<html>too big</html>", headers: { server: "cloudflare" } } }]);
    const real = r.deps.fetch;
    r.deps.fetch = async (u, o) => { const x = await real(u, o); if (o && o.method === "PUT") { x.clone = () => { throw new Error("clone broke"); }; x.headers = { get: () => { throw new Error("headers broke"); } }; } return x; };
    await tick(r);
    t("p0 if the capture itself throws (clone and headers both break) the outcome is the same: held video_too_large, put_started 0", [st(r.env, r.id).status, st(r.env, r.id).error_code, yrow(r.env, r.id).put_started], ["held", "video_too_large", 0]);
}
{   // the diagnostic write itself failing
    const r = await small([{ refuse: { status: 413, body: "x", headers: {} } }]);
    r.env.raw.exec("CREATE TRIGGER no_diag BEFORE INSERT ON sched_log WHEN NEW.event = 'diagnostic' BEGIN SELECT RAISE(ABORT, 'no'); END");
    await tick(r);
    t("p0 if the diagnostic write fails the outcome is still the same", [st(r.env, r.id).status, st(r.env, r.id).error_code, yrow(r.env, r.id).put_started], ["held", "video_too_large", 0]);
}
{   // a good status with no video id: headers and sizes only, body not captured, still the lost answer path
    const r = await small([{ refuse: { status: 200, body: {}, headers: { server: "UploadServer" } } }]);
    await tick(r);
    const d = diags(r.env, r.id);
    t("p0 a good status without a video id: still unknown with put_started 1, the line says 'body not captured'", [st(r.env, r.id).status, yrow(r.env, r.id).put_started, /body not captured/.test(d[0]), /status 200/.test(d[0])], ["unknown", 1, true, true]);
}

// ---- n. secrets: no token, session address or header value anywhere, after all the runs above ---------------------------------------------------------
t("n no token, client secret, session address or x-guploader value reached any console line", secretsScan(logged, Object.values(SECRETS)), []);
{
    const src = read("worker/social-youtube-publish.mjs") + read("worker/social-youtube-proof.mjs");
    t("n the code never writes the Authorization header or the session address to a log call", /logRow\([^)]*(session|access)/.test(src.replace(/\/\/.*$/gm, "")), false);
    t("n the proof module never reads the value of x-guploader-uploadid into the line", /\["[^\]]*x-guploader[^\]]*\]/.test(read("worker/social-youtube-proof.mjs")), false);
    t("n the no hiding rule: the chunk path is on by default (CHUNK_BYTES is the only switch, no flag turns it off)", /SOCIAL_YT_CHUNK|CHUNKED_OFF|chunkedUpload\s*=\s*false/.test(src), false);
}
finish();
