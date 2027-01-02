// "Which social media do you have? Check all that apply": the client Connect screen asks first (three check rows: Facebook Page,
// Instagram, YouTube) and draws only the buttons that fit what was checked. Every combination, in English and in Portuguese, on the
// numbers screen (the form sits in the grid's own card) and on the other screens (the form sits in the panel). The gates stay
// (the Facebook setting decides Not available yet; the Instagram only button exists only when its setting exists). Connected rows are
// locked and ticked. The last answer is remembered in this browser, scoped to the business.
//   node scripts/test-social-which-do-you-have.mjs
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { Node } from "./social-page-harness.mjs";
import { t, finish } from "./social-scheduler-test-kit.mjs";

const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const flush = async () => { for (let i = 0; i < 12; i++) { await new Promise((r) => setImmediate(r)); } };

function page(lang, server, o) {
    const x = o || {};
    const doc = { listeners: {} };
    class N extends Node { replaceChildren() { this.textContent = ""; } }
    doc.body = new N("body", doc); doc.body.classList.add(lang === "pt" ? "lang-pt" : "lang-en");
    doc.documentElement = new N("html", doc);
    doc.createElement = (tag) => new N(tag, doc);
    doc.createTextNode = (text) => { const n = new N("#text", doc); n._text = String(text); return n; };
    const box = new N("div", doc); box.id = "socialConnect"; box.hidden = true; doc.body.appendChild(box);
    const grid = new N("div", doc); grid.id = "socialGrid";
    if (x.grid !== false) { doc.body.appendChild(grid); }
    doc.getElementById = (id) => (id === "socialConnect" ? box : id === "socialGrid" && x.grid !== false ? grid : null);
    doc.querySelector = (sel) => doc.body.querySelector(sel);
    doc.addEventListener = (k, f) => { (doc.listeners[k] = doc.listeners[k] || []).push(f); };
    doc.dispatchEvent = (ev) => { (doc.listeners[ev.type] || []).forEach((f) => f(ev)); };
    const calls = [], top = { location: { href: "" } };
    const store = x.store || {};
    if (x.which) { store["apex_social_which_" + (x.cid || "biz-1")] = JSON.stringify(x.which); }
    const writes = [];
    const cid = x.cid === null ? null : (x.cid || "biz-1");
    const win = {
        sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        location: { search: "?portal=1&lang=" + lang, origin: "https://apex.resonateai.online" },
        localStorage: { getItem: (k) => (k === "apex_client_token" ? "portal-session" : k === "apex_client_id" ? cid : k in store ? store[k] : null), setItem: (k, v) => { writes.push([k, v]); store[k] = v; } },
        addEventListener() {}, top, apexIsNative: x.native ? () => true : undefined
    };
    const fetch = async (url, init) => {
        const u = new URL(url); const call = { path: u.pathname.replace("/api/portal/social", ""), method: (init && init.method) || "GET", body: init && init.body ? JSON.parse(init.body) : null }; calls.push(call);
        const r = server(call) || { status: 404, body: {} };
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
    };
    class CustomEvent { constructor(type) { this.type = type; } }
    const ctx = vm.createContext({ window: win, document: doc, fetch, CustomEvent, Promise, JSON, String, Number, encodeURIComponent, RegExp, Error, Object, Array, Date, console: { log() {}, error() {} } });
    vm.runInContext(read("social-client-mode.js"), ctx);
    const home = () => (x.grid !== false && grid.all().some((n) => n.tagName === "INPUT") ? grid : box);   // connected: the numbers screen draws its own grid, the form is in the panel
    const all = () => home().all();
    const connectButtons = () => all().filter((n) => n.tagName === "BUTTON" && /^(Connect|Conectar) /.test(n.textContent)).map((n) => n.textContent);
    // The Ads tick box (added 2027-01-02, proved in scripts/test-social-ads-boost.mjs) is a fourth choice inside the Facebook answer, not one of the three "which social media" rows.
    const isAds = (n) => (n.tagName === "INPUT" && n.getAttribute("data-which") === "ads") || (n.tagName === "LABEL" && n.children[0] && n.children[0].getAttribute && n.children[0].getAttribute("data-which") === "ads");
    const rows = () => all().filter((n) => n.tagName === "LABEL" && !isAds(n));
    const inputs = () => all().filter((n) => n.tagName === "INPUT" && !isAds(n));
    const tick = async (label) => { const r = rows().find((n) => n.children[1] && n.children[1].textContent === label); const cb = r.children[0]; cb.checked = !cb.checked; (cb.listeners.change || []).forEach((f) => f({})); await flush(); };
    const click = async (label) => { const b = all().find((n) => n.tagName === "BUTTON" && n.textContent === label); if (!b) { throw new Error("no button: " + label); } (b.listeners.click || []).forEach((f) => f({})); await flush(); };
    return { mode: win.SocialMode, doc, box, grid, calls, top, writes, store, home, all, connectButtons, rows, inputs, tick, click, text: () => home().textContent, boot: async () => { win.SocialMode.boot(); await flush(); } };
}
const META = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, accounts: [], features: [] }, o || {}) });
const YT = (o) => ({ status: 200, body: Object.assign({ available: true, connected: false, channel: null, features: [] }, o || {}) });
const START = (c) => (c.path === "/connect/start" ? { status: 200, body: { url: "https://www.facebook.com/dialog/oauth?x=1" } } : c.path === "/youtube/start" ? { status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } } : c.path === "/connect/disconnect" ? { status: 200, body: { note_en: "Disconnected.", note_pt: "Desconectado." } } : null);
const serverOf = (meta, yt, more) => (c) => (more && more(c)) || (c.path === "/connect/state" ? meta : c.path === "/youtube/state" ? yt : null);

const W = {
    en: { rows: ["Facebook Page", "Instagram", "YouTube"], none: "Check the ones you have.", q: "Which social media do you have?", q2: "Check all that apply.", title: "Connect your social media", fb: "Connect Facebook", fbNote: "We connect your Page.", both: "Connect Facebook and Instagram", bothNote: "Your Instagram comes with your Page, if it is linked to it.", help: "Is your Instagram linked to your Facebook Page?", helpText: "If yes, use this button. If your Instagram is not linked to a Page, uncheck Facebook above: you will see the Instagram only button.", ig: "Connect Instagram only", igNote: "You sign in with your Meta business account.", calm: "This route is for posting and social numbers. It does not bring messages or comments.", yt: "Connect YouTube", ytNote: "You sign in with your Google Account. It is separate from Facebook and Instagram.", no: "Not available yet.", connected: "Connected", add: "Want to add YouTube? Check it above.", off: "Disconnect", yes: "Yes, disconnect and delete", metaTitle: ["Facebook", "Instagram", "Facebook and Instagram"], ytTitle: "YouTube connection" },
    pt: { rows: ["Página do Facebook", "Instagram", "YouTube"], none: "Marque as que você tem.", q: "Quais redes sociais você tem?", q2: "Marque todas as que você tem.", title: "Conecte as suas redes sociais", fb: "Conectar o Facebook", fbNote: "Nós conectamos a sua Página.", both: "Conectar Facebook e Instagram", bothNote: "O seu Instagram vem junto com a sua Página, se ele estiver ligado a ela.", help: "O seu Instagram está ligado à sua Página do Facebook?", helpText: "Se sim, use este botão. Se o seu Instagram não está ligado a uma Página, desmarque o Facebook acima: você verá o botão só do Instagram.", ig: "Conectar só o Instagram", igNote: "Você entra com a sua conta empresarial da Meta.", calm: "Este caminho serve para publicar e para os números das redes sociais. Ele não traz as mensagens nem os comentários.", yt: "Conectar o YouTube", ytNote: "Você entra com a sua Conta do Google. É separado do Facebook e do Instagram.", no: "Ainda não disponível.", connected: "Conectado", add: "Quer somar o YouTube? Marque ele acima.", off: "Desconectar", yes: "Sim, desconectar e apagar", metaTitle: ["Facebook", "Instagram", "Facebook e Instagram"], ytTitle: "Conexão com o YouTube" }
};

// Which buttons each combination draws. [fb, ig, yt] -> the Meta button key (or null) and whether YouTube has its button.
function expectFor(c, igSetting) {
    const [fb, ig, yt] = c;
    const meta = fb && !ig ? "fb" : fb && ig ? "both" : !fb && ig ? (igSetting ? "ig" : null) : null;
    const out = []; if (meta) { out.push(meta); } if (yt) { out.push("yt"); }
    return out;
}
const COMBOS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]].map((c) => c.map((v) => !!v));
const NAMES = ["Facebook Page", "Instagram", "YouTube"];

for (const lang of ["en", "pt"]) {
    const w = W[lang];
    for (const where of ["grid", "panel"]) {
        const opts = { grid: where === "grid" };
        // ---- every combination, ticked by hand from a blank screen, with the Instagram only setting on and off ----
        for (const igSetting of [true, false]) {
            for (const c of COMBOS) {
                const label = lang + " " + where + " " + c.map((v, i) => (v ? NAMES[i] : "-")).join("+") + (igSetting ? "" : " (no Instagram only setting)");
                const p = page(lang, serverOf(META(igSetting ? { instagram_login_available: true } : {}), YT(), START), opts);
                await p.boot();
                for (let i = 0; i < 3; i++) { if (c[i]) { await p.tick(w.rows[i]); } }
                const want = expectFor(c, igSetting).map((k) => ({ fb: w.fb, both: w.both, ig: w.ig, yt: w.yt })[k]);
                const text = p.text();
                t(label + ": exactly the buttons that fit (and the help link only when both Facebook and Instagram are checked)", [p.connectButtons(), p.all().some((n) => n.tagName === "BUTTON" && n.textContent === w.help)], [want, c[0] && c[1]]);
                t(label + ": the three check rows are there with the question, and they show what was checked", [p.rows().map((r) => r.children[1].textContent), p.inputs().map((n) => n.checked), text.includes(w.q), text.includes(w.q2), text.includes(w.title)], [w.rows, c, true, true, true]);
                const lines = [c[0] && !c[1] ? w.fbNote : null, c[0] && c[1] ? w.bothNote : null, !c[0] && c[1] && igSetting ? w.igNote : null, !c[0] && c[1] && igSetting ? w.calm : null, c[2] ? w.ytNote : null].filter(Boolean);
                t(label + ": the short line under each button (and the calm note for Instagram only) and nothing else", [lines.every((l) => text.includes(l)), !(!c[0] && c[1] && !igSetting) || (!text.includes(w.igNote) && !text.includes(w.calm) && text.includes(w.no)), !c[0] && !c[1] && !c[2] ? text.includes(w.none) : !text.includes(w.none)], [true, true, true]);
                if (!c[0] && !c[1] && !c[2]) { t(label + ": nothing checked says Check the ones you have and draws no button", p.connectButtons(), []); }
            }
        }
        // ---- the Facebook setting missing: Not available yet, no Meta button, YouTube stays independent ----
        {
            const p = page(lang, serverOf(META({ available: false, instagram_login_available: true }), YT(), START), opts);
            await p.boot();
            await p.tick(w.rows[0]); await p.tick(w.rows[1]);
            t(lang + " " + where + ": Facebook setting missing: Facebook and Instagram checked gives Not available yet and no Meta button", [p.connectButtons(), p.text().includes(w.no)], [[], true]);
            await p.tick(w.rows[2]);
            t(lang + " " + where + ": Facebook setting missing: YouTube still has its own button", p.connectButtons(), [w.yt]);
        }
        // ---- the buttons start the same things as before ----
        {
            const mk = () => page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), opts);
            let p = mk(); await p.boot(); await p.tick(w.rows[0]); await p.click(w.fb);
            t(lang + " " + where + ": Connect Facebook starts the Facebook connect with no kind and sends the whole window to Facebook", [p.calls.filter((c) => c.path === "/connect/start").map((c) => c.body), p.top.location.href], [[{}], "https://www.facebook.com/dialog/oauth?x=1"]);
            p = mk(); await p.boot(); await p.tick(w.rows[0]); await p.tick(w.rows[1]); await p.click(w.both);
            t(lang + " " + where + ": Connect Facebook and Instagram starts the Facebook connect with no kind", p.calls.filter((c) => c.path === "/connect/start").map((c) => c.body), [{}]);
            p = mk(); await p.boot(); await p.tick(w.rows[1]); await p.click(w.ig);
            t(lang + " " + where + ": Connect Instagram only starts with kind instagram and nothing else", [p.calls.filter((c) => c.path === "/connect/start").map((c) => c.body), p.top.location.href], [[{ kind: "instagram" }], "https://www.facebook.com/dialog/oauth?x=1"]);
            p = mk(); await p.boot(); await p.tick(w.rows[2]); await p.click(w.yt);
            t(lang + " " + where + ": Connect YouTube is independent: it starts the YouTube connect and sends the window to Google, and nothing goes to the Facebook start", [p.calls.filter((c) => c.path === "/youtube/start").length, p.calls.filter((c) => c.path === "/connect/start").length, p.top.location.href], [1, 0, "https://accounts.google.com/o/oauth2/v2/auth?x=1"]);
            // the help link
            p = mk(); await p.boot(); await p.tick(w.rows[0]); await p.tick(w.rows[1]);
            const helpBtn = () => p.all().find((n) => n.tagName === "BUTTON" && n.textContent === w.help);
            t(lang + " " + where + ": the help link is closed first", [helpBtn().getAttribute("aria-expanded"), p.text().includes(w.helpText)], ["false", false]);
            await p.click(w.help);
            t(lang + " " + where + ": the help link opens the answer (and keeps the keyboard on the link)", [helpBtn().getAttribute("aria-expanded"), p.text().includes(w.helpText), p.doc.focused === helpBtn()], ["true", true, true]);
            await p.click(w.help);
            t(lang + " " + where + ": the help link closes it again", p.text().includes(w.helpText), false);
            // the keyboard stays on the box that was ticked
            p = mk(); await p.boot(); await p.tick(w.rows[1]);
            t(lang + " " + where + ": after ticking, the keyboard is still on that check box", p.doc.focused === p.inputs()[1], true);
        }
        // ---- connected: the rows are locked and ticked; YouTube can still be added ----
        {
            const connectedMeta = META({ connected: true, instagram_login_available: true, accounts: [{ network: "facebook", name: "Example Roofing", health: "ok", webhook_subscribed: true }, { network: "instagram", handle: "exampleroofing", name: "x", health: "ok", webhook_subscribed: true }] });
            const p = page(lang, serverOf(connectedMeta, YT(), START), opts);
            await p.boot();
            t(lang + " " + where + ": connected (changed 2027-01-01: a connected network is never offered again): only the YouTube row is drawn, unticked and free, no Connected rows", [p.inputs().map((n) => n.checked), p.inputs().map((n) => n.disabled), p.rows().map((n) => n.children[1].textContent), p.text().split(w.connected).length - 1], [[false], [false], [w.rows[2]], 0]);
            t(lang + " " + where + ": connected: no Facebook, Instagram or YouTube connect button until YouTube is checked, and the plain line asking to check what they have (the old add YouTube line is replaced by it)", [p.connectButtons(), p.text().includes(w.none)], [[], true]);
            t(lang + " " + where + ": connected: the connection card (names, Disconnect) is still there", [p.box.textContent.includes("Facebook: Example Roofing"), p.box.textContent.includes("@exampleroofing"), p.all().some((n) => n.tagName === "BUTTON" && n.textContent === w.off) || p.box.all().some((n) => n.tagName === "BUTTON" && n.textContent === w.off)], [true, true, true]);
            await p.tick(w.rows[2]);
            t(lang + " " + where + ": connected: checking YouTube gives its own Connect YouTube button only", p.connectButtons().concat(p.box.all().filter((n) => n.tagName === "BUTTON" && n.textContent === w.yt).map((n) => n.textContent)).filter((v, i, a) => a.indexOf(v) === i), [w.yt]);
            const b = p.box.all().find((n) => n.tagName === "BUTTON" && n.textContent === w.off);
            (b.listeners.click || []).forEach((f) => f({})); await flush();
            const yes = p.box.all().find((n) => n.tagName === "BUTTON" && n.textContent === w.yes);
            t(lang + " " + where + ": Disconnect asks first (Yes, disconnect and delete) and sends nothing yet", [!!yes, p.calls.filter((c) => c.path === "/connect/disconnect").length], [true, 0]);
            (yes.listeners.click || []).forEach((f) => f({})); await flush();
            t(lang + " " + where + ": the confirmed Disconnect sends the confirmation", p.calls.filter((c) => c.path === "/connect/disconnect").map((c) => c.body), [{ confirm: true }]);
            // YouTube connected only (changed 2027-01-01: a connected network is never offered again)
            const ytOn = YT({ connected: true, channel: { name: "Chan", handle: "chan", health: "ok" }, posting_enabled: true });
            const q = page(lang, serverOf(META({ instagram_login_available: true }), ytOn, START), opts);
            await q.boot();
            t(lang + " " + where + ": YouTube connected, Facebook and Instagram not: only the Facebook Page and Instagram rows are drawn, unticked and free; YouTube is not offered again", [q.inputs().map((n) => n.checked), q.inputs().map((n) => n.disabled), q.rows().map((n) => n.children[1].textContent)], [[false, false], [false, false], [w.rows[0], w.rows[1]]]);
            // all three connected: no check boxes at all, no Connect button
            const r = page(lang, serverOf(connectedMeta, ytOn, START), opts);
            await r.boot();
            t(lang + " " + where + ": all three connected: no check box screen and no Connect button at all", [r.box.all().filter((n) => n.tagName === "INPUT").length, r.grid.all().filter((n) => n.tagName === "INPUT").length, r.box.all().concat(r.grid.all()).filter((n) => n.tagName === "BUTTON" && /^(Connect|Conectar) /.test(n.textContent)).length, r.box.textContent.includes(w.q)], [0, 0, 0, false]);
        }
        // ---- remembered across visits, scoped to the business ----
        {
            const p = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), opts);
            await p.boot(); await p.tick(w.rows[0]); await p.tick(w.rows[2]);
            t(lang + " " + where + ": the answer is saved under a key that holds the business, with only three true or false marks", [p.writes.length, p.writes[p.writes.length - 1]], [2, ["apex_social_which_biz-1", JSON.stringify({ fb: true, ig: false, yt: true })]]);
            const again = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), Object.assign({ store: p.store }, opts));
            await again.boot();
            t(lang + " " + where + ": the next visit shows the same ticks and the same buttons with no new tick", [again.inputs().map((n) => n.checked), again.connectButtons()], [[true, false, true], [w.fb, w.yt]]);
            const other = page(lang, serverOf(META({ instagram_login_available: true }), YT(), START), Object.assign({ store: p.store, cid: "biz-2" }, opts));
            await other.boot();
            t(lang + " " + where + ": another business in the same browser does not inherit the answer", [other.inputs().map((n) => n.checked), other.connectButtons()], [[false, false, false], []]);
            const nobody = page(lang, serverOf(META(), YT(), START), Object.assign({ cid: null }, opts));
            await nobody.boot(); await nobody.tick(w.rows[0]);
            t(lang + " " + where + ": no business known: the screen still works and nothing is stored", [nobody.writes.length, nobody.connectButtons()], [0, [w.fb]]);
            const junk = page(lang, serverOf(META(), YT(), START), Object.assign({ store: { "apex_social_which_biz-1": "{not json" } }, opts));
            await junk.boot();
            t(lang + " " + where + ": a damaged saved answer is ignored", junk.inputs().map((n) => n.checked), [false, false, false]);
        }
    }
    // ---- nothing available at all: the form is not drawn ----
    {
        const p = page(lang, serverOf(META({ available: false }), YT({ available: false }), START));
        await p.boot();
        t(lang + ": nothing available: one Not available yet line, no check rows", [p.grid.textContent, p.inputs().length], [W[lang].no, 0]);
    }
    // ---- one form per screen ----
    {
        const p = page(lang, serverOf(META(), YT(), START)); await p.boot();
        t(lang + ": the numbers screen with nothing connected draws the three check rows once (in the grid, not also in the panel)", [p.grid.all().filter((n) => n.tagName === "INPUT").length, p.box.all().filter((n) => n.tagName === "INPUT").length], [3, 0]);
        const q = page(lang, serverOf(META(), YT(), START), { grid: false }); await q.boot();
        t(lang + ": the other screens draw the three check rows once, in the panel", q.box.all().filter((n) => n.tagName === "INPUT").length, 3);
    }
}
// ---- the setting file: the words exist in both languages, no pop up, no HTML writing, only the answer marks are stored ----
{
    const src = read("social-client-mode.js");
    const part = src.slice(src.indexOf("// ---- \"Which social media do you have?\""), src.indexOf("function line(box, text, cls)"));
    t("the new code writes no HTML, opens no pop up, and stores only the three marks under the business key", [/innerHTML|insertAdjacentHTML|document\.write|outerHTML/.test(part), /(^|[^A-Za-z0-9_.])(confirm|alert|prompt)\s*\(/.test(part.replace(/\/\/.*$/gm, "")), (part.match(/localStorage\.setItem\(/g) || []).length, /JSON\.stringify\(\{ fb: sel\.fb, ig: sel\.ig, yt: sel\.yt \}\)/.test(part)], [false, false, 1, true]);
    t("no loud colour: the new styles carry only the page's own colours with a calm fallback (ink, gold, the border line; the soft green went with the removed Connected label, 2027-01-01)", [...new Set((part.match(/#[0-9a-fA-F]{3,8}\b/g) || []).map((c) => c.toLowerCase()))].sort(), ["#1a1a1d", "#c9a43a", "#e8e2d9"]);
    t("Portuguese carries its accents", /\b(nao|voce|pagina do Facebook|nos conectamos)\b/i.test(part), false);
    t("the three screens load the setting file with ONE version stamp", ["social.html", "social-calendar.html", "social-inbox.html"].map((f) => (read(f).match(/social-client-mode\.js\?v=(\d+)/) || [])[1]).filter((v, i, a) => a.indexOf(v) === i).length, 1);
}
finish();
