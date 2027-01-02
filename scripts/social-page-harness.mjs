// Runs the REAL page script of social-calendar.html in a node vm against a tiny fake page (a few hundred lines of
// DOM) and a fake Worker. Nothing is drawn and nothing leaves the machine. Tests use it to drive the page the way a
// person does (click, press a key, drag, type) and then look at what the page sent to the Worker.
// Not a test itself (the name does not start with test-).
import vm from "node:vm";
import { readFileSync } from "node:fs";

const here = (p) => new URL("../" + p, import.meta.url);

// ---- a very small DOM -----------------------------------------------------------------------------------------
class ClassList {
    constructor(node) { this.node = node; }
    list() { return String(this.node._cls || "").split(/\s+/).filter(Boolean); }
    add(...c) { const l = this.list(); c.forEach((x) => { if (!l.includes(x)) { l.push(x); } }); this.node._cls = l.join(" "); }
    remove(...c) { this.node._cls = this.list().filter((x) => !c.includes(x)).join(" "); }
    contains(c) { return this.list().includes(c); }
    toggle(c, force) { const on = force === undefined ? !this.contains(c) : !!force; if (on) { this.add(c); } else { this.remove(c); } return on; }
}
export class Node {
    constructor(tag, doc) {
        this.tagName = String(tag || "div").toUpperCase(); this.doc = doc; this.children = []; this.parent = null;
        this.attrs = {}; this._cls = ""; this._text = ""; this.listeners = {}; this.hidden = false; this.value = ""; this.checked = false;
        this.disabled = false; this.draggable = false; this.classList = new ClassList(this); this.style = {}; this.title = "";
        this.href = ""; this.src = ""; this.alt = ""; this.maxLength = 0; this.accept = ""; this.multiple = false; this.files = [];
        this.scrollTop = 0; this.selected = false; this.placeholder = ""; this.autocomplete = ""; this.rows = 0; this.target = ""; this.rel = "";
    }
    get className() { return this._cls; }
    set className(v) { this._cls = String(v); }
    get type() { return this.attrs.type || ""; }
    set type(v) { this.attrs.type = String(v); }
    get id() { return this.attrs.id || ""; }
    set id(v) { this.attrs.id = String(v); }
    get textContent() { return this.tagName === "#TEXT" ? this._text : this.children.map((c) => c.textContent).join(""); }
    set textContent(v) {
        this.children.forEach((c) => { c.parent = null; }); this.children = [];
        const text = v === null || v === undefined ? "" : String(v);
        if (this.tagName === "#TEXT") { this._text = text; return; }
        if (text) { const n = new Node("#text", this.doc); n._text = text; n.parent = this; this.children.push(n); }
    }
    set innerHTML(v) { if (v === "") { this.textContent = ""; } else { throw new Error("the page must never set innerHTML to text"); } }
    get innerHTML() { return ""; }
    appendChild(c) { if (c.parent) { c.parent.children = c.parent.children.filter((x) => x !== c); } c.parent = this; this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parent = null; return c; }
    replaceWith(n) { const p = this.parent; if (!p) { return; } if (n.parent) { n.parent.children = n.parent.children.filter((x) => x !== n); } const i = p.children.indexOf(this); n.parent = p; p.children[i] = n; this.parent = null; }
    insertBefore(c, ref) { if (c.parent) { c.parent.children = c.parent.children.filter((x) => x !== c); } c.parent = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) { this.children.push(c); } else { this.children.splice(i, 0, c); } return c; }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === "class") { this._cls = String(v); } }
    getAttribute(k) { if (k === "class") { return this._cls; } return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    scrollTo() {}
    focus() { this.doc.focused = this; }
    contains(n) { for (let x = n; x; x = x.parent) { if (x === this) { return true; } } return false; }
    matches(sel) {
        return sel.split(",").some((one) => {
            one = one.trim();
            const m = /^([a-zA-Z0-9]*)((?:[.#][\w-]+|\[[\w-]+(?:=["']?[^\]"']*["']?)?\])*)$/.exec(one);
            if (!m) { return false; }
            if (m[1] && m[1].toUpperCase() !== this.tagName) { return false; }
            const parts = m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || [];
            return parts.every((p) => {
                if (p[0] === ".") { return this.classList.contains(p.slice(1)); }
                if (p[0] === "#") { return this.id === p.slice(1); }
                const am = /^\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]$/.exec(p);
                if (!am) { return false; }
                const v = this.getAttribute(am[1]);
                return am[2] === undefined ? v !== null : v === am[2];
            });
        });
    }
    closest(sel) { for (let x = this; x; x = x.parent) { if (x.matches && x.matches(sel)) { return x; } } return null; }
    all() { const out = []; const walk = (n) => { n.children.forEach((c) => { out.push(c); walk(c); }); }; walk(this); return out; }
    querySelectorAll(sel) {
        const parts = sel.trim().split(/\s+/);
        const last = parts[parts.length - 1];
        return this.all().filter((n) => n.matches(last) && parts.slice(0, -1).every((p) => { for (let x = n.parent; x; x = x.parent) { if (x.matches(p)) { return true; } } return false; }));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const IDS = ["appHeader", "headerEmail", "headerRole", "viewSeg", "acctFilter", "newPostBtn", "topMsg", "offBar", "needBar", "prevMonth", "nextMonth", "calTitle", "todayBtn", "calHost", "dayList", "legend", "acctGrid", "sheet", "sheetBox", "sheetTitle", "sheetClose", "sheetBody", "toast", "rhythmBtn", "rhythmSheet", "rhythmTitle", "rhythmClose", "rhythmBody", "progressBox", "trayBox", "newPostMsg", "boostOverlay", "boostBox", "boostTitle", "boostClose", "boostBody"];

export function makeHarness(opts) {
    const o = opts || {};
    const clock = { ms: o.now || Date.parse("2026-12-29T20:46:00Z") };
    const doc = { focused: null, visibilityState: "visible", listeners: {}, byId: {}, lang: o.lang || "en" };
    doc.body = new Node("body", doc); doc.body.classList.add(doc.lang === "en" ? "lang-en" : "lang-pt");
    doc.createElement = (tag) => new Node(tag, doc);
    doc.createTextNode = (text) => { const n = new Node("#text", doc); n._text = String(text); return n; };
    doc.getElementById = (id) => doc.byId[id] || null;
    doc.addEventListener = (type, fn) => { (doc.listeners[type] = doc.listeners[type] || []).push(fn); };
    doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
    doc.querySelector = (sel) => doc.body.querySelector(sel);
    for (const id of IDS) { const n = new Node(["newPostBtn", "rhythmBtn", "prevMonth", "nextMonth", "todayBtn", "sheetClose", "rhythmClose", "boostClose"].includes(id) ? "button" : "div", doc); n.id = id; doc.byId[id] = n; doc.body.appendChild(n); }
    ["month", "week", "queue"].forEach((v) => { const b = new Node("button", doc); b.setAttribute("data-view", v); doc.byId.viewSeg.appendChild(b); });
    ["sheetTitle", "sheetClose", "sheetBody"].forEach((id) => doc.byId.sheetBox.appendChild(doc.byId[id]));
    doc.byId.sheet.appendChild(doc.byId.sheetBox);
    ["rhythmTitle", "rhythmClose", "rhythmBody"].forEach((id) => doc.byId.rhythmSheet.appendChild(doc.byId[id]));
    ["offBar", "needBar", "sheet", "rhythmSheet", "toast"].forEach((id) => { doc.byId[id].hidden = true; });
    doc.byId.acctFilter.tagName = "SELECT";

    const calls = [];                 // every call the page made to the Worker
    const h = { doc, clock, calls, gesture: "", timers: [], errors: [], winListeners: {} };
    const server = { handle: o.server || (() => ({ status: 404, body: {} })) };
    h.server = server;
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body, blob: async () => ({}) });
    const apiFetch = async (path, fo) => {
        const method = (fo && fo.method) || "GET";
        const call = { path: path.split("?")[0], query: path.includes("?") ? path.slice(path.indexOf("?") + 1) : "", method, body: fo && fo.body !== undefined ? JSON.parse(JSON.stringify(fo.body)) : null, gesture: h.gesture };
        calls.push(call);
        const r = await server.handle(call);
        return reply(r.status || 200, r.body === undefined ? {} : r.body);
    };
    const apiRaw = async (path, blob, signal) => {
        calls.push({ path: path.split("?")[0], query: path.includes("?") ? path.slice(path.indexOf("?") + 1) : "", method: "POST", body: { raw: true, size: blob && blob.size }, gesture: h.gesture, aborted: !!(signal && signal.aborted) });
        if (h.onRaw) { const r = await h.onRaw(calls[calls.length - 1], signal); if (r) { return reply(r.status || 200, r.body === undefined ? {} : r.body); } }
        return reply(200, { part: { partNumber: 1, etag: "e1" } });
    };
    h.gets = [];
    const apiGet = async (path, range) => { h.gets.push({ path, range: range || "" }); const r = h.onGet ? await h.onGet(path, range) : null; return reply(r ? r.status : 200, r ? r.body : {}); };
    class FakeAbort { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } }

    class FakeDate extends Date {
        constructor(...a) { if (a.length) { super(...a); } else { super(clock.ms); } }
        static now() { return clock.ms; }
    }
    const store = {};
    const win = {
        apexIsEn: () => doc.lang === "en", apexSidePath: undefined, matchMedia: (q) => ({ matches: /1099/.test(String(q)) ? !!(h.mobile || h.narrow) : !!h.mobile, addEventListener() {}, addListener() {} }),
        location: { href: "" }, addEventListener(type, fn) { (h.winListeners[type] = h.winListeners[type] || []).push(fn); }, setInterval: (fn, ms) => { h.timers.push({ fn, ms, every: true }); return h.timers.length; },
        setTimeout: (fn, ms) => { h.timers.push({ fn, ms, every: false }); return h.timers.length; }, clearTimeout() {}, clearInterval() {}, pwaClearEstDrafts: undefined
    };
    const ctx = vm.createContext({
        document: doc, window: win, Date: FakeDate, Intl, JSON, Math, Promise, Array, Object, String, Number, RegExp, Error, Set, Map, parseInt, parseFloat, isNaN, encodeURIComponent, decodeURIComponent,
        console: { log() {}, error() {}, warn() {}, info() {}, debug() {} }, setTimeout: win.setTimeout, clearTimeout() {}, setInterval: win.setInterval,
        sessionStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } },
        URL: { createObjectURL: () => "blob:fake", revokeObjectURL() {} }, createImageBitmap: async () => ({ width: 100, height: 100 }),
        fetch: async () => { throw new Error("the page called fetch directly"); },
        apiFetch, apiRaw, apiGet, AbortController: FakeAbort, WORKER_URL: "https://worker.test", currentUser: {}, isEn: () => doc.lang === "en", t: (pt, en) => (doc.lang === "en" ? en : pt),
        FileReader: function () {}
    });
    // opts.globals: names the page reads before its own script runs (SocialMode for CLIENT mode). Staff tests pass none.
    if (o.globals) { Object.assign(ctx, o.globals); }
    ctx.window.document = doc;
    h.ctx = ctx; h.store = store;

    // the shared grid, exactly as the page loads it
    vm.runInContext(readFileSync(here("datetime.js"), "utf8"), ctx, { filename: "datetime.js" });
    vm.runInContext(readFileSync(here("calendar-grid.js"), "utf8"), ctx, { filename: "calendar-grid.js" });
    ctx.CalendarGrid = win.CalendarGrid;
    const page = readFileSync(here("social-calendar.html"), "utf8");
    const a = page.indexOf("/* CALENDAR-START */"), b = page.indexOf("/* CALENDAR-END */");
    h.source = page.slice(a, b);
    vm.runInContext(h.source + "\n;this.__state = state;", ctx, { filename: "social-calendar.html" });

    h.state = () => ctx.state;
    h.setLang = (lang) => { doc.lang = lang; doc.body._cls = lang === "en" ? "lang-en" : "lang-pt"; (doc.listeners["apex:langchange"] || []).forEach((f) => f({})); };
    h.flush = async (n) => { for (let i = 0; i < (n || 12); i++) { await new Promise((r) => setImmediate(r)); } };
    // an event travels from the target up to the top, like in a browser
    h.fire = (node, type, extra) => {
        let stopped = false;
        const ev = Object.assign({ type, target: node, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; }, relatedTarget: null }, extra || {});
        for (let x = node; x && !stopped; x = x.parent) {
            ev.currentTarget = x;
            const list = (x.listeners[type] || []).slice();
            if (type === "click" && typeof x.onclick === "function") { list.push(x.onclick); }
            for (const fn of list) { fn.call(x, ev); }
        }
        return ev;
    };
    const textOf = (n) => (n.textContent || "").trim();
    h.click = async (node) => { if (!node) { h.errors.push("no such button"); return; } h.gesture = "click:" + textOf(node).slice(0, 60); h.fire(node, "click"); await h.flush(); h.gesture = ""; };
    h.key = async (node, key) => { if (!node) { h.errors.push("no such node"); return { defaultPrevented: false }; } h.gesture = "key:" + key; const ev = h.fire(node, "keydown", { key, code: key }); await h.flush(); h.gesture = ""; return ev; };
    h.type = (node, value) => { node.value = value; h.fire(node, "input"); h.fire(node, "change"); };
    h.drag = async (fromNode, toNode) => {
        h.gesture = "drag";
        const dt = { data: {}, setData(k, v) { this.data[k] = v; }, getData(k) { return this.data[k] || ""; }, effectAllowed: "", dropEffect: "" };
        h.fire(fromNode, "dragstart", { dataTransfer: dt }); h.fire(toNode, "dragover", { dataTransfer: dt }); h.fire(toNode, "drop", { dataTransfer: dt }); h.fire(fromNode, "dragend", { dataTransfer: dt });
        await h.flush(); h.gesture = "";
    };
    // a file dragged from the desktop onto a node, then up to the window like in a browser
    h.dropFiles = async (node, files, type) => {
        const ev = { type: type || "drop", target: node, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, dataTransfer: { types: ["Files"], files, dropEffect: "" } };
        const t0 = ev.type;
        for (let x = node; x; x = x.parent) { ev.currentTarget = x; for (const fn of (x.listeners[t0] || []).slice()) { fn.call(x, ev); } }
        for (const fn of (h.winListeners[t0] || []).slice()) { fn(ev); }
        await h.flush();
        return ev;
    };
    h.all = (sel) => doc.body.querySelectorAll(sel);
    h.one = (sel) => doc.body.querySelector(sel);
    h.byText = (text, scope) => ((scope || doc.body).all().filter((n) => (n.tagName === "BUTTON" || n.attrs.role === "button") && textOf(n) === text));
    h.text = (scope) => textOf(scope || doc.body);
    h.start = async () => { vm.runInContext("pageReady();", ctx); await h.flush(); };
    h.scheduleCalls = () => calls.filter((c) => /\/schedule$/.test(c.path));
    return h;
}

// ---- a fake Worker for the page (what the list route sends, shaped like the real one) -------------------------------------------
export const ACCOUNTS = [
    { id: "apex-instagram-en", network: "instagram", language: "en", name: "apexbusinesssystem.en", handle: "apexbusinesssystem.en", health: "ok", posting_enabled: true, daily_cap: 10 },
    { id: "apex-facebook-en", network: "facebook", language: "en", name: "Apex Business Systems", handle: "", health: "ok", posting_enabled: true, daily_cap: 10 },
    { id: "apex-instagram-pt", network: "instagram", language: "pt", name: "apexbusinesssystem", handle: "apexbusinesssystem", health: "ok", posting_enabled: true, daily_cap: 10 },
    { id: "apex-facebook-pt", network: "facebook", language: "pt", name: "Apex Business System", handle: "", health: "ok", posting_enabled: true, daily_cap: 10 }
];
export function fakeItem(o) {
    const x = Object.assign({ id: "i1", group_id: "g1", connection_id: "apex-instagram-en", format: "ig_image", caption: "Hello", media_ids: [], alt_texts: [], scheduled_for_ms: Date.parse("2026-12-30T15:00:00Z"), scheduled_local: "2026-12-30 10:00", time12: "10:00 AM", status: "draft", approved_by: null, approved_at: null, post_url: null, published_at: null, error_code: null, reason: null, unknown_outcome: false, attempts: 0, next_attempt_at: null, updated_at: "2026-12-29T15:00:00.000Z", reapprove: false }, o || {});
    return x;
}
// store: { items: [...], extra: {...list fields...}, onCall(call) }
export function fakeWorker(store) {
    return (call) => {
        const s = store;
        if (s.onCall) { const r = s.onCall(call); if (r) { return r; } }
        if (call.method === "GET" && call.path === "/api/bs/social/posts") {
            const month = (call.query.match(/month=([\d-]+)/) || [])[1] || "2026-12";
            const items = s.items.filter((i) => i.scheduled_local && i.scheduled_local.slice(0, 7) === month && i.status !== "canceled");
            return { status: 200, body: Object.assign({ month, now_ms: s.now_ms || Date.parse("2026-12-29T20:46:00Z"), publishing_enabled: true, zone: "America/New_York", items, unscheduled: s.items.filter((i) => !i.scheduled_local && i.status === "draft"), needs_you: { items: s.items.filter((i) => ["failed", "unknown", "held"].includes(i.status)), accounts: [], reapprove: s.items.filter((i) => i.status === "draft" && i.reapprove) }, accounts: s.accounts || ACCOUNTS, media: s.media || [], formats: ["fb_post", "fb_photo", "fb_reel", "ig_image", "ig_carousel", "ig_reel", "ig_story"] }, s.extra || {}) };
        }
        if (call.method === "POST" && /\/update$/.test(call.path)) {
            const it = s.items.find((i) => i.id === call.body.item_id);
            if (!it) { return { status: 404, body: {} }; }
            const wasApproved = !!it.approved_by;
            if (call.body.scheduled_local) { it.scheduled_local = call.body.scheduled_local; it.time12 = null; }
            if (wasApproved) { it.status = "draft"; it.approved_by = null; it.reapprove = true; }
            return { status: 200, body: { item: it, approval_reset: wasApproved } };
        }
        if (call.method === "POST" && /\/schedule$/.test(call.path)) {
            const it = s.items.find((i) => i.id === call.body.item_id);
            if (it) { it.status = "scheduled"; it.approved_by = "nicole@x.test"; it.reapprove = false; }
            return { status: 200, body: { items: it ? [it] : [], warnings: [] } };
        }
        return { status: 200, body: {} };
    };
}
