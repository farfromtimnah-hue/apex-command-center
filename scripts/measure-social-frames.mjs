// Measures the three client Social windows (social.html, social-calendar.html, social-inbox.html) inside the portal's
// frame, in a REAL browser (Chrome for Testing), and says how much blank space sits under the content.
//
//   node scripts/measure-social-frames.mjs            after the fix (the portal's own size handler is used)
//   node scripts/measure-social-frames.mjs --before   the old fixed size (no handler), for the comparison
//
// Nothing is mocked inside the pages: a local static server serves the repo, and the only fake is the Worker (every call to
// apex-api.farfromtimnah.workers.dev is answered from the fixtures below). The host page uses the portal's real stylesheet
// (portal-ui.css) and the portal's real size handler, cut out of portal.html, so a change there is measured here.
// It needs Chrome: CHROME_BIN, or the Chrome for Testing in the Playwright cache, or Google Chrome. With none it FAILS.
import http from "node:http";
import { readFileSync, existsSync, readdirSync, mkdtempSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir, homedir } from "node:os";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BEFORE = process.argv.includes("--before");
const WORKER = "https://apex-api.farfromtimnah.workers.dev";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".woff2": "font/woff2", ".woff": "font/woff" };

function findChrome() {
    const c = [process.env.CHROME_BIN];
    const pw = join(homedir(), "Library/Caches/ms-playwright");
    if (existsSync(pw)) { for (const d of readdirSync(pw).filter((x) => x.startsWith("chromium-"))) { c.push(join(pw, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")); } }
    c.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    const found = c.find((p) => p && existsSync(p));
    if (!found) { throw new Error("Chrome not found (set CHROME_BIN). Looked at: " + c.filter(Boolean).join(" | ")); }
    return found;
}

// ---- the portal's real size handler, cut out of portal.html --------------------------------------------------------------
const portal = readFileSync(join(ROOT, "portal.html"), "utf8");
const a = portal.indexOf("// Each social page reports its real height");
const b = portal.indexOf("function socialFramesLang()", a);
if (a < 0 || b < 0) { throw new Error("the portal's size handler was not found in portal.html (markers moved)"); }
const HANDLER = portal.slice(a, b);

// ---- fixtures: the Worker's answers -------------------------------------------------------------------------------------------
const NOT_CONNECTED = { "/connect/state": { available: true, connected: false, accounts: [], features: [], instagram_login_available: true }, "/youtube/state": { available: true, connected: false, channel: null, features: [] } };
const SOCIAL_DATA = { "": { sync_on: true, channels: [
    { id: "c-ig", network: "instagram", language: "en", name: "test_ig", state: "collecting", can_refresh: true, saved_day: "2027-01-01", updated_at: "2027-01-01T15:00:00Z", numbers: [{ metric: "followers_count", value: 120, day: "2027-01-01" }, { metric: "media_count", value: 14, day: "2027-01-01" }], posts: [] },
    { id: "c-fb", network: "facebook", language: "en", name: "Test Page", state: "collecting", can_refresh: true, saved_day: "2027-01-01", updated_at: "2027-01-01T15:00:00Z", numbers: [{ metric: "fan_count", value: 88, day: "2027-01-01" }], posts: [] }] } };
const META_ON = { available: true, connected: true, accounts: [{ network: "facebook", name: "Test Page", health: "ok" }, { network: "instagram", name: "test_ig", health: "ok" }], features: [] };
const YT_ON = { available: true, connected: true, channel: { name: "Test Channel", handle: "testchannel", health: "ok" }, posting_enabled: true, features: [] };
const CONNECTED = Object.assign({ "/connect/state": META_ON, "/youtube/state": { available: true, connected: false, channel: null, features: [] } }, SOCIAL_DATA);
const YT_ONLY = Object.assign({ "/connect/state": { available: true, connected: false, accounts: [], features: [], instagram_login_available: true }, "/youtube/state": YT_ON }, SOCIAL_DATA);
const ALL_THREE = Object.assign({ "/connect/state": META_ON, "/youtube/state": YT_ON }, SOCIAL_DATA);
function answer(state, path) {
    const p = path.replace(/^\/api\/portal\/social/, "").split("?")[0];
    if (state[p]) { return state[p]; }
    return { ok: true, items: [], posts: [], rows: [], accounts: [], metrics: {}, comments: [], threads: [], conversations: [] };
}

const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/__host.html") {
        const page = u.searchParams.get("page") || "social.html";
        const html = '<!doctype html><html class="portal-ui"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/portal-ui.css"></head>' +
            '<body style="margin:0"><div id="tabHost"></div><footer id="legalFoot" style="height:44px;background:#eee">legal footer</footer>' +
            "<script>localStorage.setItem('apex_client_token','test-token');localStorage.setItem('apex_client_id','test-client-temp-001');" +
            (BEFORE ? "" : HANDLER) +
            "var f=document.createElement('iframe');f.className='social-frame';f.setAttribute('src'," + JSON.stringify(page + "?portal=1&lang=en") + ");document.getElementById('tabHost').appendChild(f);</script></body></html>";
        res.writeHead(200, { "Content-Type": "text/html" }); res.end(html); return;
    }
    const file = join(ROOT, decodeURIComponent(u.pathname));
    if (!file.startsWith(ROOT) || !existsSync(file) || !isFile(file)) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" }); res.end(readFileSync(file));
});
function isFile(p) { try { return statSync(p).isFile(); } catch (e) { return false; } }
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = "http://127.0.0.1:" + server.address().port;

// ---- a small Chrome DevTools client ---------------------------------------------------------------------------------------------
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(findChrome(), ["--headless=new", "--remote-debugging-port=" + port, "--user-data-dir=" + mkdtempSync(join(tmpdir(), "apex-measure-")), "--no-first-run", "--disable-gpu", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", process.env.DEBUG_CHROME ? "inherit" : "ignore"] });
async function until(fn, ms, what) { const t0 = Date.now(); for (;;) { try { const v = await fn(); if (v) { return v; } } catch (e) { /* retry */ } if (Date.now() - t0 > ms) { throw new Error("timed out: " + what); } await new Promise((r) => setTimeout(r, 100)); } }
const targets = await until(async () => (await fetch("http://127.0.0.1:" + port + "/json/list")).json().then((l) => (l.find((x) => x.type === "page") ? l : null)), 15000, "Chrome to start");
const ws = new WebSocket(targets.find((x) => x.type === "page").webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error("DevTools socket failed")); });
let seq = 0; const waiting = new Map(); const handlers = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && waiting.has(d.id)) { const w = waiting.get(d.id); waiting.delete(d.id); d.error ? w.j(new Error(JSON.stringify(d.error))) : w.r(d.result); } else { handlers.forEach((h) => h(d)); } };
const send = (method, params) => new Promise((r, j) => { const id = ++seq; waiting.set(id, { r, j }); ws.send(JSON.stringify({ id, method, params: params || {} })); });
let fixtures = NOT_CONNECTED; const workerCalls = [];
handlers.push(async (d) => {
    if (d.method !== "Fetch.requestPaused") { return; }
    const { requestId, request } = d.params;
    try {
        if (request.url.startsWith(ORIGIN)) { await send("Fetch.continueRequest", { requestId }); return; }
        if (request.url.startsWith(WORKER)) {
            const cors = [{ name: "Access-Control-Allow-Origin", value: "*" }, { name: "Access-Control-Allow-Headers", value: "*" }, { name: "Access-Control-Allow-Methods", value: "*" }];
            if (request.method === "OPTIONS") { await send("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: cors }); return; }
            workerCalls.push(request.method + " " + request.url.slice(WORKER.length));
            await send("Fetch.fulfillRequest", { requestId, responseCode: 200, responseHeaders: cors.concat([{ name: "Content-Type", value: "application/json" }]), body: Buffer.from(JSON.stringify(answer(fixtures, request.url.slice(WORKER.length)))).toString("base64") }); return;
        }
        await send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    } catch (e) { /* page went away */ }
});
await send("Page.enable"); await send("Runtime.enable"); await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
const evalIn = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) { throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); } return r.result.value; };

// ---- the measuring -------------------------------------------------------------------------------------------------------------
const PAGES = ["social.html", "social-calendar.html", "social-inbox.html"];
const VIEWS = [["desktop 1200x900", 1200, 900, false], ["phone 390x844", 390, 844, true]];
const STATES = [["not connected", NOT_CONNECTED], ["connected", CONNECTED], ["only YouTube", YT_ONLY], ["all three", ALL_THREE]];
const rows = [];
for (const [vname, w, h, mobile] of VIEWS) {
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    for (const [sname, st] of STATES) {
        for (const page of PAGES) {
            fixtures = st; workerCalls.length = 0;
            await send("Page.navigate", { url: ORIGIN + "/__host.html?page=" + page });
            await new Promise((r) => setTimeout(r, 3500));
            const m = await evalIn(`(function(){var f=document.querySelector('iframe.social-frame');var d=f.contentDocument;var fr=f.getBoundingClientRect();var ft=document.getElementById('legalFoot').getBoundingClientRect();
              var kids=[].slice.call(d.body.children).filter(function(e){var s=d.defaultView.getComputedStyle(e);return s.display!=='none'&&s.position!=='fixed'&&e.getBoundingClientRect().height>0;});
              var last=kids.reduce(function(m,e){return Math.max(m,e.getBoundingClientRect().bottom+d.defaultView.scrollY);},0);
              var g=d.getElementById('socialGrid'),c=d.getElementById('socialConnect');var ord=g&&c?(g.compareDocumentPosition(c)&4?'numbers first':'panel first'):'';var txt=c&&!c.hidden?c.innerText:'';var offered=[].slice.call(d.querySelectorAll('label.check')).map(function(l){return l.innerText.trim();});var cbtn=[].slice.call(d.querySelectorAll('button')).map(function(b){return b.innerText.trim();}).filter(function(x){return /^Connect /.test(x);});var pnum=(g?g.querySelectorAll('.sc-num').length:0);
              return {panelText:txt.split(String.fromCharCode(10)).join(' | ').trim(),order:ord,offered:offered.join('|'),connectButtons:cbtn.join('|'),numberBoxes:pnum,panelVisible:!!(c&&!c.hidden),panelH:c?Math.round(c.getBoundingClientRect().height):0,staleLine:/connection panel above/.test(d.body.innerText),frame:Math.round(fr.height),bodyH:Math.round(d.body.getBoundingClientRect().height),lastContentBottom:Math.round(last),footerGap:Math.round(ft.top-fr.bottom),docScroll:d.documentElement.scrollHeight,vh:d.defaultView.innerHeight};})()`);
            rows.push({ view: vname, state: sname, page, ...m, blankUnderContent: Math.max(0, m.frame - m.lastContentBottom), calls: workerCalls.length });
        }
    }
}
// A pop over sheet opened inside the window gets the window's full size; closing it returns to the content size.
const sheetRows = [];
if (!BEFORE) {
    await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const [page, open, close] of [["social-calendar.html", "document.getElementById('sheet').hidden=false", "document.getElementById('sheet').hidden=true"], ["social-inbox.html", "document.getElementById('ibSheetBg').className='ib-sheetbg is-on'", "document.getElementById('ibSheetBg').className='ib-sheetbg'"]]) {
        fixtures = CONNECTED;
        await send("Page.navigate", { url: ORIGIN + "/__host.html?page=" + page });
        await new Promise((r) => setTimeout(r, 3500));
        const h = () => evalIn("(function(){var f=document.querySelector('iframe.social-frame');return {h:Math.round(f.getBoundingClientRect().height),sheet:f.getAttribute('data-sheet')};})()");
        const before = await h();
        await evalIn("document.querySelector('iframe.social-frame').contentWindow.eval(" + JSON.stringify(open) + ")"); await new Promise((r) => setTimeout(r, 800));
        const during = await h();
        await evalIn("document.querySelector('iframe.social-frame').contentWindow.eval(" + JSON.stringify(close) + ")"); await new Promise((r) => setTimeout(r, 800));
        const after = await h();
        await new Promise((r) => setTimeout(r, 1500));
        const later = await h();
        sheetRows.push({ page, contentHeight: before.h, sheetOpenHeight: during.h, sheetFlag: during.sheet, afterClose: after.h, stillSame: later.h === after.h });
    }
    console.log("Pop over sheets (window 1200x900, full size is 750):"); console.table(sheetRows);
}
console.log((BEFORE ? "BEFORE (fixed size, no handler)" : "AFTER (portal size handler)") + "\n");
console.log("social.html facts (numbers first, what the panel offers):"); for (const r of rows.filter((x) => x.page === "social.html" && x.view.startsWith("desktop"))) { console.log("  [" + r.state + "] panel says: " + (r.panelText || "(nothing)")); } console.table(rows.filter((r) => r.page === "social.html").map((r) => ({ view: r.view, state: r.state, order: r.order, numberBoxes: r.numberBoxes, panelVisible: r.panelVisible, panelH: r.panelH, checkRowsOffered: r.offered, connectButtons: r.connectButtons, staleLine: r.staleLine })));
console.table(rows.map((r) => ({ view: r.view, state: r.state, page: r.page, frameHeight: r.frame, contentBottom: r.lastContentBottom, blankUnderContent: r.blankUnderContent, footerGapBelowFrame: r.footerGap, workerCalls: r.calls })));
chrome.kill(); server.close();
if (!BEFORE) {
    const bad = rows.filter((r) => r.blankUnderContent > 24 || Math.abs(r.footerGap) > 1);
    if (bad.length) { console.log("FAIL: blank space under content (more than 24 px) or the footer not directly under the frame:", JSON.stringify(bad.map((r) => [r.view, r.state, r.page, r.blankUnderContent, r.footerGap]))); process.exit(1); }
    const wrong = [];
    for (const r of rows.filter((x) => x.page === "social.html")) {
        if (r.staleLine) { wrong.push([r.view, r.state, "stale line on the page"]); }
        if (r.state === "connected" && (r.order !== "numbers first" || r.numberBoxes < 3 || r.offered !== "YouTube" || r.connectButtons !== "")) { wrong.push([r.view, r.state, r.order, r.numberBoxes, r.offered, r.connectButtons]); }
        if (r.state === "only YouTube" && (r.order !== "numbers first" || r.offered !== "Facebook Page|Instagram" || /YouTube/.test(r.offered))) { wrong.push([r.view, r.state, r.order, r.offered]); }
        if (r.state === "all three" && (r.order !== "numbers first" || r.offered !== "" || r.connectButtons !== "" || !r.panelVisible)) { wrong.push([r.view, r.state, r.order, r.offered, r.connectButtons, r.panelVisible]); }
        if (r.state === "not connected" && (r.offered !== "Facebook Page|Instagram|YouTube")) { wrong.push([r.view, r.state, r.offered]); }
    }
    if (wrong.length) { console.log("FAIL: the numbers page does not show the right connect material:", JSON.stringify(wrong)); process.exit(1); }
    const badSheet = sheetRows.filter((r) => r.sheetOpenHeight !== 750 || r.sheetFlag !== "1" || r.afterClose !== r.contentHeight || !r.stillSame);
    if (badSheet.length) { console.log("FAIL: a pop over sheet did not get the full window or the window did not return:", JSON.stringify(badSheet)); process.exit(1); }
    console.log("PASS: every window ends within 24 px of its last content and the footer sits directly under the frame; pop over sheets get the full window and it returns.");
}
process.exit(0);
