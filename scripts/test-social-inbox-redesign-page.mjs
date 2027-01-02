// Apex Social Inbox redesign, the PAGE: the real page script runs in a small stand-in page against made up data.
// Two views (Channels, Mail), Inbox and Archived, rows, the open panel, archive and the e key, topic and assign, saved replies and
// pay links, the translate split screen, pictures and emoji in messages, client mode, and the look rules in the style sheet.
// No network, no real token, nothing is sent anywhere.
//
//   node scripts/test-social-inbox-redesign-page.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const here = (p) => new URL("../" + p, import.meta.url);
const read = (p) => readFileSync(here(p), "utf8");
const out = console.log.bind(console);
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const slice = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); } return src.slice(i, j); };

const page = read("social-inbox.html");
const script = slice(page, "/* INBOX-START */", "/* INBOX-END */");
const css = slice(page, "<style", "</style>");

// ---- static rules of the look and of the page ----------------------------------------------------------------------------------------------
t("no browser pop ups, no innerHTML, no inline fixed styles in the page script", [/(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(script.replace(/askConfirm\(/g, "")), /innerHTML|insertAdjacentHTML/.test(script), /\.style\.cssText|setAttribute\(["']style/.test(script)], [false, false, false]);
t("the page loads no outside font and no outside script of its own (the existing Firebase scripts stay)", [/fonts\.googleapis|fonts\.gstatic/.test(page), /<link[^>]+href="https?:\/\//.test(page)], [false, false]);
const field = /\.ib-field \{([^}]*)\}/.exec(css), focus = /\.ib-field:focus-within \{([^}]*)\}/.exec(css), ta = /\.ib-field textarea \{([^}]*)\}/.exec(css);
t("the reply field has a visible edge: gray fill, a 1.5px outline, and a 2px gold outline with a white fill on focus (it must never be invisible again)", [/background:\s*rgba\(120,\s*120,\s*128,\s*\.10\)/.test(field[1]), /inset 0 0 0 1\.5px rgba\(60,\s*60,\s*67,\s*\.28\)/.test(field[1]), /inset 0 0 0 2px var\(--gold\)/.test(focus[1]), /background:\s*#fff/.test(focus[1]), /background:\s*transparent/.test(ta[1]) && !/!important/.test(field[1])], [true, true, true, true, true]);
t("glass look: translucent cards, backdrop blur of 30px or more with saturation, a bright top edge, a sticky dark glass toolbar", [/\.ib-box \{[^}]*rgba\(255,255,255,\.56\)/.test(css), /\.ib-box \{[^}]*blur\(32px\) saturate\(200%\)/.test(css), /\.ib-box \{[^}]*inset 0 1px 0 rgba\(255,255,255,\.95\)/.test(css), /\.ib-toolbar \{[^}]*position: sticky/.test(css), /\.ib-toolbar \{[^}]*rgba\(26,26,29,\.82\)/.test(css), /prefers-reduced-motion/.test(css)], [true, true, true, true, true, true]);
t("no small capitals and no uppercase transform in the new rules, no dark mode", [/ib-[^{]*\{[^}]*text-transform/.test(css), /font-variant/.test(css.slice(css.indexOf("Inbox redesign"))), /prefers-color-scheme/.test(css)], [false, false, false]);
const newCss = css.slice(css.indexOf("Inbox redesign (2026-12-31)"));
const hexes = Array.from(new Set((newCss.match(/#[0-9a-fA-F]{3,6}\b/g) || []).map((h) => h.toLowerCase()))).sort();
t("the colours of the new rules are only the listed ones (the report lists every new value)", hexes.filter((h) => !["#fff", "#000", "#f4f2ee", "#8b867f", "#a8842a", "#6c6a70", "#3c3b6e", "#009c3b", "#002776", "#ffdf00", "#b22234", "#1a1a1d"].includes(h)), []);
t("the type labels: DM gold, Comment white with a black outline, Story soft gray, Collab solid black, each with its own icon", [/\.ib-t-dm \{[^}]*rgba\(201,164,58,\.36\)/.test(css), /\.ib-t-comment, \.ib-t-mention \{[^}]*inset 0 0 0 1\.5px var\(--text\)/.test(css), /\.ib-t-story \{[^}]*var\(--ib-fill\)/.test(css), /\.ib-t-collab \{[^}]*background: var\(--text\); color: #fff/.test(css), ["dm", "comment", "story", "collab", "mention"].every((k) => css.includes(".ib-ico-" + k + " {"))], [true, true, true, true, true]);
t("an unread row: gold dot with a halo, bold name; an assigned row: gold wash and edge; yours: stronger", [/\.ib-row\.is-unread \.ib-dot \{[^}]*var\(--gold\)[^}]*0 0 0 3px var\(--gold-dim\)/.test(css), /\.ib-row\.is-unread \.ib-nm \{[^}]*font-weight: 700/.test(css), /\.ib-row\.is-assigned \{[^}]*rgba\(201,164,58,\.16\)[^}]*inset 3px 0 0 var\(--gold\)/.test(css), /\.ib-row\.is-assigned\.is-mine \{[^}]*rgba\(201,164,58,\.30\)/.test(css)], [true, true, true, true]);
t("the hidden attribute is honoured by the toolbar, its switches and the panel (a display rule must not show a hidden skills switch or an empty panel)", /\.ib-toolbar\[hidden\], \.ib-toolbar \[hidden\], \.ib-conv\[hidden\][^}]*display: none !important/.test(css), true);
t("rows and buttons are at least 44px high (phone tap targets)", [/\.ib-row \{[^}]*min-height: 64px/.test(css), /\.ib-btn \{[^}]*min-height: 44px/.test(css), /\.ib-seg button \{[^}]*min-height: 44px/.test(css), /\.ib-chip \{[^}]*min-height: 44px/.test(css), /@media \(max-width: 780px\) \{[^\n]*\.ib-split \{ grid-template-columns: 1fr; \}/.test(css)], [true, true, true, true, true]);
t("the page keeps its header, its nav and the bilingual setup", [/id="appHeader"/.test(page), /id="navSidebar"/.test(page), /body class="lang-pt"/.test(page), /body\.lang-pt \.show-en/.test(page)], [true, true, true, true]);
{   // every new visible string exists in Portuguese and English, the Portuguese with its accents
  const pairs = Array.from(script.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g));
  t("every sentence of the page script has both languages (" + pairs.length + " pairs)", pairs.filter((p) => !p[1].trim() || !p[2].trim()).length, 0);
  t("the Portuguese is written with its accents (no stripped forms)", /\b(nao|conexao|pagina|voce|permissao|traducao)\b/i.test(pairs.map((p) => p[1]).join(" ")), false);
  t("no long dash or en dash in what a person reads", /[\u2013\u2014]/.test(pairs.map((p) => p[1] + p[2]).join(" ")), false);
}
t("the three copies of the page are identical", ["www/", "ios/App/App/public/"].map((d) => read(d + "social-inbox.html") === page), [true, true]);

// ---- a small stand-in page ---------------------------------------------------------------------------------------------------------------
function FakeNode(tag, doc) { this.tagName = String(tag).toUpperCase(); this.doc = doc; this.children = []; this.attributes = {}; this.listeners = {}; this._text = ""; this.className = ""; this.value = ""; this.disabled = false; this.hidden = false; this.style = {}; this.id = ""; this.checked = false; this.parentNode = null; }
Object.defineProperty(FakeNode.prototype, "textContent", { get() { return this.children.length ? this._text + this.children.map((c) => c.textContent).join(" ") : this._text; }, set(v) { this.children = []; this._text = String(v); } });
FakeNode.prototype.appendChild = function (c) { if (c.parentNode) { c.parentNode.children = c.parentNode.children.filter((x) => x !== c); } c.parentNode = this; this.children.push(c); return c; };
FakeNode.prototype.append = function (...cs) { cs.forEach((c) => { const n = typeof c === "string" ? Object.assign(new FakeNode("#text", this.doc), { _text: c }) : c; if (n.parentNode) { n.parentNode.children = n.parentNode.children.filter((x) => x !== n); } n.parentNode = this; this.children.push(n); }); };
FakeNode.prototype.replaceChildren = function (...cs) { this.children.forEach((c) => { c.parentNode = null; }); this.children = []; this._text = ""; this.append(...cs); };
FakeNode.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); if (k === "id") { this.id = String(v); } };
FakeNode.prototype.getAttribute = function (k) { return k in this.attributes ? this.attributes[k] : null; };
FakeNode.prototype.addEventListener = function (e, fn) { (this.listeners[e] = this.listeners[e] || []).push(fn); };
FakeNode.prototype.click = function () { (this.listeners.click || []).forEach((fn) => fn({ target: this, preventDefault() {} })); };
FakeNode.prototype.fire = function (e) { (this.listeners[e] || []).forEach((fn) => fn({ target: this })); };
FakeNode.prototype.scrollHeight = 777;
FakeNode.prototype.focus = function () { this.focused = true; };
FakeNode.prototype.select = function () {};
FakeNode.prototype.walk = function (fn) { fn(this); this.children.forEach((c) => c.walk(fn)); };
FakeNode.prototype.replaceWith = function (n) { this.replacedBy = n; };

const T0 = Date.parse("2026-12-30T20:00:00Z");
const iso = (m) => new Date(T0 + m * 60000).toISOString();
const ACCOUNTS = [{ id: "ig-en", network: "instagram", language: "en", name: "apex.en", health: "ok" }, { id: "ig-pt", network: "instagram", language: "pt", name: "apex.pt", health: "ok" }, { id: "fb-en", network: "facebook", language: "en", name: "Apex Page", health: "ok" }, { id: "fb-pt", network: "facebook", language: "pt", name: "Apex Pagina", health: "ok" }, { id: "yt-en", network: "youtube", language: "en", name: "Apex Business System", health: "ok" }, { id: "yt-pt", network: "youtube", language: "pt", name: "Apex Business System BR", health: "ok" }];
const STAFF = [{ id: "aaaaaaaaaaaaaaaaaaaa", email: "nicole@x.test", name: "Nicole", role: "developer", has_picture: false }, { id: "bbbbbbbbbbbbbbbbbbbb", email: "rafa@x.test", name: "Pr. Rafa", role: "rafa", has_picture: true }];
const TOPICS = [{ id: "topic-tech-support", name: "Tech support", retired: false }, { id: "topic-sales-help", name: "Sales help", retired: false }];
const TEMPLATES = [
  { id: "tpl-pay-link", title: "Send the pay link", text: "Hi {name}! Here is the link to subscribe: {pay_link}", group_name: "Pricing and signup", text_pt: "Oi {name}! Aqui está o link para assinar: {pay_link}", quick: true, retired: false },
  { id: "t2", title: "Thanks", text: "Thank you {name}!", group_name: "Thanks and follow up", text_pt: "Obrigada {name}!", quick: true, retired: false },
  { id: "t3", title: "Hello then", text: "{name}, we are on it.", group_name: "Support", text_pt: "", quick: false, retired: false },
  { id: "t4", title: "Old one", text: "retired text", group_name: "Support", text_pt: "", quick: true, retired: true },
  { id: "t5", title: "Comma first", text: "Thanks, {name}! See you.", group_name: "Support", text_pt: "", quick: false, retired: false }];
const CHANNELS = [{ connection_id: "ig-en", network: "instagram", language: "en", name: "apex.en", pay_link: null, pay_link_default: "https://apex.resonateai.online/join/pay.html?src=ig&lang=en", pay_link_effective: "https://apex.resonateai.online/join/pay.html?src=ig&lang=en" },
  { connection_id: "ig-pt", network: "instagram", language: "pt", name: "apex.pt", pay_link: null, pay_link_default: "https://apex.resonateai.online/join/pt/pay.html?src=igbr&lang=pt", pay_link_effective: "https://apex.resonateai.online/join/pt/pay.html?src=igbr&lang=pt" },
  { connection_id: "fb-en", network: "facebook", language: "en", name: "Apex Page", pay_link: null, pay_link_default: null, pay_link_effective: null }];
const item = (o) => Object.assign({ sid: o.id, at: iso(0), key: "dm:" + o.id, kind: "dm", type: "DM", connection_id: "ig-en", network: "instagram", language: "en", name: "Person", handle: null, initials_of: { customer_name: "Person Name", customer_handle: "" }, preview: "hello", preview_kind: null, unread: 0, archived: false, topic_id: null, assigned_to: null, pic_url: null }, o);
const ITEMS = [
  item({ id: "d1", name: "Maria Souza", language: "pt", connection_id: "ig-pt", at: iso(50), preview: "Oi! Quanto custa?", unread: 1, initials_of: { customer_name: "Maria Souza", customer_handle: "" }, topic_id: "topic-sales-help", assigned_to: "rafa@x.test", pic_url: "https://scontent.fbcdn.net/m.jpg" }),
  item({ id: "c1", kind: "comment", key: "comment:c1", type: "Comment", name: "Dave Carter", at: iso(45), preview: "Does this work for roofing?", unread: 2, initials_of: { customer_name: "Dave Carter", customer_handle: "carter" }, assigned_to: "nicole@x.test", latest_id: "c2" }),
  item({ id: "d2", name: "Jenna Wu", at: iso(20), type: "Story", preview: null, preview_kind: { kind: "story_reaction", en: "Reacted to your story with 🔥", pt: "Reagiu ao seu story com 🔥" }, unread: 1, initials_of: { customer_name: "Jenna Wu", customer_handle: "" } }),
  item({ id: "d3", name: "Pastor Rafa", at: iso(10), type: "Collab", preview: null, unsupported: true, unread: 0, topic_id: "topic-tech-support", initials_of: { customer_name: "Pastor Rafa", customer_handle: "" } }),
  item({ id: "d4", name: "Tom Reilly", connection_id: "fb-en", network: "facebook", at: iso(5), preview: "<b>I cannot log in</b>", unread: 0, initials_of: { customer_name: "", customer_handle: "" } }),
  item({ id: "m1", kind: "mention", key: "mention:m1", type: "Mention", name: "@tagger", handle: "tagger", at: iso(3), preview: "Look at Apex!", unread: 1, mention_kind: "caption", mention_status: "new", can_reply: true, initials_of: { customer_name: "", customer_handle: "tagger" } })
];
const mkConv = (o) => Object.assign({ id: "d1", connection_id: "ig-pt", network: "instagram", language: "pt", customer_label: "Maria Souza", customer_name: "Maria Souza", customer_handle: null, status: "open", unread_count: 0, assigned_to: null, last_message_at: iso(50), last_preview: "Oi! Quanto custa?", window_open: true, blocked: false, handoff_pending: false, picture_url: null }, o || {});

function boot(opts) {
  const o = opts || {};
  const doc = { created: [], nodes: {}, createElement(tag) { const n = new FakeNode(tag, doc); doc.created.push(n); return n; }, createTextNode(s) { return Object.assign(new FakeNode("#text", doc), { _text: String(s) }); }, getElementById(id) { return doc.nodes[id] || (doc.nodes[id] = Object.assign(new FakeNode("div", doc), { id })); }, addEventListener(type, fn) { (doc.docListeners[type] = doc.docListeners[type] || []).push(fn); }, docListeners: {}, visibilityState: "visible", body: new FakeNode("body") };
  const ctx = { releases: [], doc, posted: [], en: true, files: [], store: {}, clipboard: null, items: (o.items || ITEMS).slice(), opened: {}, calls: {} };
  const mem = (x) => ({ getItem: (k) => (k in x ? x[k] : null), setItem: (k, v) => { x[k] = String(v); }, removeItem: (k) => { delete x[k]; } });
  const session = { apex_role: o.role === undefined ? "" : o.role, apex_email: "nicole@x.test" };
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body, blob: async () => ({ size: 3 }) });
  const router = async (path, fo) => {
    const method = (fo && fo.method) || "GET", p = path.split("?")[0];
    ctx.posted.push([path, fo && fo.body, method]);
    if (ctx.holdIf && ctx.holdIf(p, fo && fo.body)) { await new Promise((r) => { ctx.releases.push(r); }); }
    if (o.client) {
      if (p === "/api/bs/social/inbox") { return reply(200, { me: "", people: [], handoff_ready: false, for_me_count: 0, conversations: [mkConv({ id: "d1", unread_count: 1, customer_label: "Maria Souza", assigned_to: "rafa@x.test" }), mkConv({ id: "d9", status: "done", customer_label: "Old Lead" })], unread_total: 1, counts: {}, next_before: null, accounts: ACCOUNTS }); }
      if (/inbox\/open/.test(p)) { return reply(200, ctx.opened); }
      return reply(404, { error: "no" });
    }
    if (p === "/api/bs/social/inbox") { return reply(200, { me: "nicole@x.test", people: STAFF.map((s) => ({ email: s.email, name: s.name })), handoff_ready: true, for_me_count: 0, conversations: [], unread_total: 3, counts: {}, next_before: null, accounts: ACCOUNTS }); }
    if (p === "/api/bs/social/inbox/items") {
      const q = new URLSearchParams(path.split("?")[1] || "");
      const arch = q.get("show") === "archived";
      if (q.get("before")) { return reply(200, { me: "nicolel@x.test", items: [item({ id: "old1", at: iso(-500), name: "Older Person", preview: "an old one" })], counts: { inbox: 7, archived: 0 }, next_before: null, accounts: ACCOUNTS.map((a) => ({ id: a.id, network: a.network, language: a.language, name: a.name })) }); }
      const list = ctx.items.filter((i) => !!i.archived === arch && (!q.get("language") || i.language === q.get("language")));
      return reply(200, { me: "nicole@x.test", items: list, counts: q.get("nocounts") === "1" ? null : { inbox: ctx.items.filter((i) => !i.archived).length, archived: ctx.items.filter((i) => i.archived).length }, next_before: ctx.more || null, accounts: ACCOUNTS.map((a) => ({ id: a.id, network: a.network, language: a.language, name: a.name })), skills_active: false });
    }
    if (p === "/api/bs/social/inbox/skills") { return reply(200, { people: STAFF.map((x) => ({ id: x.id, email: x.email, name: x.name, role: x.role, topic_ids: [] })), me: STAFF[0].id, can_edit_all: true }); }
    if (p === "/api/bs/social/inbox/prefs") { return reply(200, { prefs: ctx.prefs || {} }); }
    if (p === "/api/bs/social/inbox/topics") { return reply(200, { topics: TOPICS, my_skills: ctx.mySkills || [] }); }
    if (p === "/api/bs/social/inbox/staff") { return reply(200, { people: STAFF }); }
    if (p === "/api/bs/social/inbox/channel-links") { return reply(200, { channels: CHANNELS }); }
    if (p === "/api/bs/social/inbox/templates") { return reply(200, { templates: TEMPLATES }); }
    if (/staff-avatar/.test(p)) { return reply(200, {}); }
    if (/inbox\/open/.test(p)) { return reply(200, ctx.opened[fo.body.conversation_id] || ctx.opened); }
    if (p === "/api/bs/social/inbox/comments/thread") { return reply(200, { thread: { id: "c1", count: 2 }, comments: [{ id: "c1", who: "Dave Carter (@carter)", text: "Does this work for roofing?", status: "seen", created_at: iso(40), network: "instagram", is_reaction: false, private_days_left: 5 }, { id: "c2", who: "Dave Carter (@carter)", text: "Also change orders?", status: "seen", created_at: iso(45), network: "instagram", is_reaction: false, private_days_left: 5, media_known: true, post_title: "Roof video" }], latest: { id: "c2", who: "Dave Carter (@carter)", author_name: "Dave Carter", author_handle: "carter", text: "Also change orders?", status: "seen", created_at: iso(45), network: "instagram", is_reaction: false, private_days_left: 5, media_known: true, post_title: "Roof video" } }); }
    if (ctx.serverOff && /inbox\/translate/.test(p)) { ctx.serverCalls = (ctx.serverCalls || 0) + 1; return reply(503, { error_en: "Translation runs on your device. It is not available on this browser. Try Chrome on a computer.", error_pt: "A tradução roda no seu aparelho.", server_off: true }); }
    if (p === "/api/bs/social/inbox/translate/thread") { const m = {}; return reply(200, { lang: fo.body.target === "pt" ? "pt-BR" : "en", model: "claude-haiku-5-5", translations: (ctx.trRefs || ["m1", "m2"]).map((r) => ({ ref: r, text: "[" + fo.body.target + "] " + r })) }); }
    if (p === "/api/bs/social/inbox/translate") { return ctx.trPaused ? reply(429, { error_en: "Translation is paused for today.", error_pt: "A tradução está pausada por hoje.", paused: true }) : reply(200, { text: "[tr] " + fo.body.text, lang: fo.body.target }); }
    if (/inbox\/(status|assign|handoff|thread-state|reply|prefs\/set)/.test(p)) { return reply(200, ctx.opened.conversation ? { conversation: ctx.opened.conversation } : { ok: true }); }
    if (/inbox\/file\//.test(p)) { ctx.files.push(p); return reply(200, {}); }
    if (/inbox\/(collab|comments|mentions)/.test(p)) { return reply(200, { invites: [], accounts: [], comments: [], mentions: [], unread_total: 0 }); }
    return reply(200, {});
  };
  const win = {
    console: { log() {}, error() {}, warn() {} }, Date, Intl, Number, Math, Object, Promise, JSON, Array, String, RegExp, Set, TextEncoder, URL: { createObjectURL: () => "blob:fake" }, encodeURIComponent, setTimeout: () => 0, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    document: doc, location: { search: o.search || "", pathname: "/social-inbox.html" }, history: { replaceState() {} }, localStorage: mem(ctx.store), sessionStorage: mem(session),
    navigator: { clipboard: { writeText: async (s) => { ctx.clipboard = s; } } }, isEn: () => ctx.en, t: (a, b) => (ctx.en ? b : a), apiFetch: router, FormData: function () { this.append = () => {}; }
  };
  if (o.client) { win.SocialMode = { client: true, connected: true, token: () => "x", path: (p) => p, boot() {} }; }
  if (o.serverTr !== false) { win.APEX_SERVER_TRANSLATE = true; }   // the page's server fallback constant: ON for the older tests, OFF in the blocks that test the default
  win.window = win; ctx.win = win;
  vm.createContext(win); vm.runInContext(script, win);
  const text = () => Object.values(doc.nodes).map((n) => n.textContent).join(" ").replace(/\s+/g, " ");
  ctx.text = text;
  ctx.find = (root, pick) => { let f = null; root.walk((n) => { if (!f && pick(n)) { f = n; } }); return f; };
  ctx.all = (root, pick) => { const f = []; root.walk((n) => { if (pick(n)) { f.push(n); } }); return f; };
  ctx.btnByText = (root, label) => ctx.find(root, (n) => n.tagName === "BUTTON" && n.textContent.replace(/\s+/g, " ").trim() === label);
  ctx.flush = async () => { for (let i = 0; i < 8; i++) { await new Promise((r) => setImmediate(r)); } };
  ctx.start = async () => { await win.pageReady(); await ctx.flush(); };
  ctx.list = () => doc.nodes.inboxList;
  ctx.boxes = () => ctx.list().children.filter((n) => /ib-box/.test(n.className));
  ctx.rows = (root) => ctx.all(root || ctx.list(), (n) => n.tagName === "BUTTON" && /(^| )ib-row( |$)/.test(n.className));
  ctx.tb = () => doc.nodes.inboxToolbar;
  return ctx;
}
const names = (rows) => rows.map((r) => (r.children[1].children.find((c) => c.tagName === "B") || {}).textContent);

// ---- the two views --------------------------------------------------------------------------------------------------------------------------
{
  const c = boot(); await c.start();
  const tb = c.tb();
  t("the toolbar: the title, Channels | Mail, Inbox (n) | Archived (n), the organize switch, Templates and New topic", [c.btnByText(tb, "Channels") ? true : false, c.btnByText(tb, "Mail") ? true : false, c.btnByText(tb, "Inbox (6)") ? true : false, c.btnByText(tb, "Archived (0)") ? true : false, /Organize by category \(DM, Comment, Story, Collab\)/.test(tb.textContent), !!c.btnByText(tb, "Templates"), !!c.btnByText(tb, "New topic"), /Inbox/.test(tb.textContent)], [true, true, true, true, true, true, true, true]);
  t("the My skills switch is hidden for a person with no skill", c.find(tb, (n) => n.id === "ibSkills").parentNode.hidden, true);
  t("Channels view: one glass box per channel account, grouped by platform with Portuguese above English: Instagram PT, Instagram EN, Facebook PT (empty), Facebook EN, YouTube PT (empty), YouTube EN (empty)", c.boxes().length, 6);
  const heads = c.boxes().map((b) => b.children[0].textContent.replace(/\s+/g, " "));
  t("each box says its network, language, account, unread count and conversation count; Portuguese above English", [/Instagram Portuguese · apex\.pt/.test(heads[0]) && /1 unread/.test(heads[0]), /Instagram English · apex\.en/.test(heads[1]) && /3 unread/.test(heads[1]) && /4 conversations/.test(heads[1]), /Facebook English/.test(heads[3]) && /all read/.test(heads[3])], [true, true, true]);
  t("a box with an unread item starts OPEN, a box where everything is read starts closed, an empty channel is closed", c.boxes().map((b) => / is-open/.test(" " + b.className)), [true, true, false, false, false, false]);
  t("the order is by platform, Portuguese then English inside each, whether or not a channel has messages", heads.map((h) => h.replace(/ · .*$/, "").replace(/\s*(No messages yet|\d+ unread|all read).*$/, "").trim()), ["Instagram Portuguese", "Instagram English", "Facebook Portuguese", "Facebook English", "YouTube Portuguese", "YouTube English"]);
  t("the flag of each account follows its language, and the real logo file is used", [c.all(c.boxes()[1], (n) => /ib-flag-us/.test(n.className)).length > 0, c.all(c.boxes()[0], (n) => /ib-flag-br/.test(n.className)).length > 0, c.all(c.boxes()[1].children[0], (n) => n.tagName === "IMG").map((i) => i.getAttribute("src"))[0]], [true, true, "assets/logos/instagram.png"]);
  // the empty channels: folded, never hidden
  t("each empty channel says No messages yet in its head, shows its flag, and has no conversation count or unread pill", [2, 4, 5].map((k) => c.boxes()[k]).map((b) => [/No messages yet/.test(b.children[0].textContent), /conversation|unread|all read/.test(b.children[0].textContent), c.all(b.children[0], (n) => /ib-flag/.test(n.className)).length]), [[true, false, 1], [true, false, 1], [true, false, 1]]);
  t("YouTube uses its real logo file (the svg) and the name in words", [c.all(c.boxes()[4].children[0], (n) => n.tagName === "IMG").map((i) => i.getAttribute("src"))[0], /YouTube Portuguese/.test(heads[4])], ["assets/logos/youtube.svg", true]);
  t("an empty channel has no rows and opens to an empty state", [c.rows(c.boxes()[2]).length, /No messages yet\. When someone writes on this channel/.test(c.boxes()[2].textContent)], [0, true]);
  c.boxes()[2].children[0].click(); await c.flush();
  t("clicking an empty channel opens it (aria-expanded true)", [/ is-open/.test(" " + c.boxes()[2].className), c.boxes()[2].children[0].getAttribute("aria-expanded")], [true, "true"]);
  c.boxes()[2].children[0].click(); await c.flush();
  t("clicking again folds it", / is-open/.test(" " + c.boxes()[2].className), false);
  c.en = false; c.win.renderInbox();
  t("Portuguese wording of an empty channel, with accents", [/Nenhuma mensagem ainda/.test(c.boxes()[2].children[0].textContent), /Nenhuma mensagem ainda\. Quando alguém escrever neste canal, a conversa aparece aqui\./.test(c.boxes()[2].textContent)], [true, true]);
  c.en = true; c.win.renderInbox();
  const open0 = c.rows(c.boxes()[1]);
  t("the box holds exactly its own channel's items, newest first", names(open0).join("|"), "Dave Carter|Jenna Wu|Pastor Rafa|@tagger");
  const maria = c.rows(c.boxes()[0])[0];
  t("a row: unread gold dot, bold name, gold brown time, the real preview text, the type label with its word, the topic label", [/is-unread/.test(maria.className), maria.children[0].className, /Maria Souza/.test(maria.children[1].textContent), /Oi! Quanto custa\?/.test(maria.children[3].textContent), /Mensagem|DM/.test(maria.children[4].textContent) && /DM/.test(maria.children[4].textContent), /Sales help/.test(maria.children[4].textContent)], [true, "ib-dot", true, true, true, true]);
  t("the date is US format: 12/30/2026 with a 12 hour clock", /12\/30\/2026,? \d{1,2}:\d\d (AM|PM)/.test(maria.children[2].textContent), true);
  t("a customer picture replaces the initials circle; with none the initials stay", [c.all(maria, (n) => n.tagName === "IMG" && n.className === "ib-pic").length, c.all(c.rows(c.boxes()[1])[0], (n) => /inbox-initials/.test(n.className)).length], [1, 1]);
  t("assigned rows: a gold wash class, a dark label with the person and 'Assigned to you' for the signed in person", [/is-assigned/.test(maria.className) && !/is-mine/.test(maria.className), /Assigned to Pr\. Rafa/.test(maria.textContent), /is-assigned is-mine/.test(c.rows(c.boxes()[1])[0].className), /Assigned to you/.test(c.rows(c.boxes()[1])[0].textContent)], [true, true, true, true]);
  t("the assigned label has the person's initial in a small circle when they have no picture", c.all(c.rows(c.boxes()[1])[0], (n) => n.className === "ib-av")[0].textContent.trim(), "N");
  const tags = c.rows(c.boxes()[1]).map((r) => r.children[4].textContent.replace(/\s+/g, " "));
  t("type labels carry the word: Comment, Story, Collab (and Mention below); No topic is written", [/Comment/.test(tags[0]), /No topic/.test(tags[0]), /Story/.test(tags[1]), /Collab/.test(tags[2]), /Tech support/.test(tags[2])], [true, true, true, true, true]);
  t("a row with no readable text says what it is in words, and markup in a preview is plain characters", [/Reacted to your story with 🔥/.test(c.rows(c.boxes()[1])[1].textContent), /Instagram sent something Apex can't show here/.test(c.rows(c.boxes()[1])[2].textContent), /<b>I cannot log in<\/b>/.test(c.rows(c.boxes()[3])[0].textContent)], [true, true, true]);
  t("the inbox count is in the header words too", /3 unread/.test(c.text()), true);

  // organize by category
  c.find(c.tb(), (n) => n.id === "ibOrg").checked = true; c.find(c.tb(), (n) => n.id === "ibOrg").fire("change"); await c.flush();
  const sub = c.all(c.boxes()[1], (n) => /ib-sub/.test(n.className)).map((n) => n.textContent.replace(/\s+/g, " ").trim());
  t("Organize by category splits each box into sections by message type with counts", sub, ["Comment · 1", "Story · 1", "Collab · 1", "Mention · 1"]);
  const prefPosts = c.posted.filter((p) => p[0] === "/api/bs/social/inbox/prefs/set");
  t("the choice is remembered only when the person changes it (one write for one change, none on load)", [prefPosts.length, prefPosts[0][1]], [1, { key: "organize", value: "1" }]);
  // mail view
  c.btnByText(c.tb(), "Mail").click(); await c.flush();
  const mail = c.rows();
  t("Mail view: ONE list of every item across channels, newest first, with the channel capsule on each row", [c.boxes().length, names(mail).join("|"), /Instagram Portuguese/.test(mail[0].textContent), c.find(c.tb(), (n) => n.id === "ibOrg").parentNode.hidden], [1, "Maria Souza|Dave Carter|Jenna Wu|Pastor Rafa|Tom Reilly|@tagger", true, true]);
  t("the view choice was saved (view = ml)", c.posted.filter((p) => p[0] === "/api/bs/social/inbox/prefs/set").map((p) => p[1].key + "=" + p[1].value), ["organize=1", "view=ml"]);
  t("a mention row is labelled Mention", /Mention/.test(mail[5].children[4].textContent), true);
  // inbox zero and archived
  const z = boot({ items: [] }); await z.start();
  t("Inbox zero: the empty Inbox says everything is handled", /Inbox zero/.test(z.text()) && /Everything is handled\. A new message from anyone brings their conversation back here\./.test(z.text()), true);
  t("Inbox zero, Channels view: the six channel rows still show underneath, folded, each saying No messages yet (nothing hidden)", [z.boxes().filter((x) => /ib-chead/.test(x.children[0].className)).length, z.boxes().slice(1).every((x) => !/ is-open/.test(" " + x.className) && /No messages yet/.test(x.children[0].textContent))], [6, true]);
  t("Inbox zero: the empty channel rows come in order by platform, Portuguese above English: Instagram, Facebook, YouTube", z.boxes().slice(1).map((x) => x.children[0].textContent.replace(/\s+/g, " ").replace(/ · .*$/, "").replace(/\s*No messages yet.*$/, "").trim()), ["Instagram Portuguese", "Instagram English", "Facebook Portuguese", "Facebook English", "YouTube Portuguese", "YouTube English"]);
  z.en = false; z.win.renderInbox();
  t("Inbox zero in Portuguese, with accents", /Caixa zerada/.test(z.text()) && /Tudo resolvido\./.test(z.text()), true);
  const ar = boot({ items: [Object.assign({}, ITEMS[3], { archived: true })] }); await ar.start();
  ar.btnByText(ar.tb(), "Archived (1)").click(); await ar.flush();
  t("the Archived view lists the archived item, and the Inbox switch is back to zero", [names(ar.rows()), ar.btnByText(ar.tb(), "Inbox (0)") ? true : false], [["Pastor Rafa"], true]);
}

// ---- opening an item: in place, under its row ----------------------------------------------------------------------------------------------
{
  const c = boot();
  c.opened = { conversation: mkConv({ id: "d1", assigned_to: "rafa@x.test", picture_url: "https://scontent.fbcdn.net/m.jpg" }), window_open: true, window_hours_left: 20, typing_enabled: false, messages: [
    { id: "m1", direction: "inbound", mid: "mid1", text: "Vi o vídeo de vocês 😍🔥 e adorei", attachments: [], created_at: iso(48) },
    { id: "m2", direction: "out", text: "Olá Maria!", sent_by: "rafa@x.test", status: "sent", attachments: [], created_at: iso(49) },
    { id: "m3", direction: "inbound", mid: "mid3", text: "Quanto custa?", attachments: [{ n: 0, type: "image", saved: true, content_type: "image/png" }, { n: 1, type: "file", saved: true, content_type: "application/pdf" }, { n: 2, type: "image", saved: false }], created_at: iso(50) },
    { id: "ev1", direction: "event", text: "👍", item: { kind: "reaction", en: "Reacted 👍 to your message", pt: "Reagiu 👍 à sua mensagem" }, attachments: [], created_at: iso(51) }] };
  c.opened = { d1: c.opened };
  await c.start();
  const row0 = c.rows(c.boxes()[0])[0];
  row0.click(); await c.flush();
  const det = c.doc.nodes.inboxDetail;
  const wrap = c.rows(c.boxes()[0])[0].parentNode;
  t("clicking a row opens the conversation IN PLACE: the panel sits inside that row's wrapper, and the row says it is expanded", [wrap.children.includes(det), det.hidden, wrap.children[0].getAttribute("aria-expanded")], [true, false, "true"]);
  t("the existing open route is called (it marks the conversation read)", c.posted.filter((p) => p[0] === "/api/bs/social/inbox/open").map((p) => p[1]), [{ conversation_id: "d1" }]);
  const top = c.find(det, (n) => n.className === "ib-ctop");
  const selects = c.all(top, (n) => n.tagName === "SELECT");
  t("the header holds the logo, the flag, the person, the Topic and Assign to selects, Translate, Archive and Collapse", [c.all(top, (n) => n.tagName === "IMG" && n.getAttribute("src") === "assets/logos/instagram.png").length > 0, c.all(top, (n) => /ib-flag-br/.test(n.className)).length > 0, selects.map((s) => s.getAttribute("aria-label")), ["Translate", "Archive", "Collapse"].map((x) => !!c.btnByText(top, x))], [true, true, ["Topic", "Assign to"], [true, true, true]]);
  const thread = c.find(det, (n) => n.className === "inbox-thread");
  const txt = thread.children.map((b) => b.textContent.replace(/\s+/g, " "));
  t("order: reaction label first, then Quanto custa, Olá Maria, Vi o vídeo", [/Reacted 👍 to your message/.test(txt[0]), /Quanto custa/.test(txt[1]), /Olá Maria/.test(txt[2]), /Vi o vídeo/.test(txt[3])], [true, true, true, true]);
  t("an emoji in a message is shown as typed text, a reaction as its label", [/😍🔥/.test(txt[3]), /Reacted 👍/.test(txt[0])], [true, true]);
  await c.flush();
  t("a saved picture (png or jpeg) shows by itself, without an extra Download press", [c.files.some((f) => /file\/m3\/0$/.test(f)), c.all(thread.children[1], (n) => n.tagName === "IMG" && n.getAttribute("src") === "blob:fake").length], [true, 1]);
  t("a saved PDF keeps its download button, an unsaved file says attachment not saved", [!!c.btnByText(thread.children[1], "Download attachment (application/pdf)"), /attachment not saved/.test(thread.children[1].textContent), c.files.some((f) => /file\/m3\/1$/.test(f))], [true, true, false]);
  t("the reply field has an id, a visible edge class and the round Send button is the one old Send button", [!!c.find(det, (n) => n.id === "replyText"), c.all(det, (n) => n.className === "ib-field").length, !!c.btnByText(det, "Send")], [true, 1, true]);
  t("the old tools are still there inside the panel", ["Unassign", "Mark done", "Mark spam", "Block", "Delete this person's messages"].filter((x) => !c.btnByText(det, x)), []);
  // quick buttons and templates
  const chips = c.all(det, (n) => /(^| )ib-chip( |$)/.test(n.className)).map((n) => n.textContent);
  t("quick buttons: the quick, not retired saved replies, the pay link one in gold, then All templates", [chips, c.all(det, (n) => /ib-chip is-pay/.test(n.className)).length], [["Send pay link", "Thanks", "All templates"], 1]);
  const ta = c.find(det, (n) => n.id === "replyText");
  const before = c.posted.length;
  c.btnByText(det, "Thanks").click(); await c.flush();
  t("a quick button fills the reply box with the Portuguese text of a Portuguese customer, the first name merged, and NEVER sends", [ta.value, c.posted.slice(before).filter((p) => /inbox\/reply/.test(p[0])).length], ["Obrigada Maria!", 0]);
  c.btnByText(det, "Send pay link").click(); await c.flush();
  t("the pay link button puts THAT channel's direct pay page (Brazilian Portuguese, src=igbr) in the box; a second insert adds to what is there", ta.value, "Obrigada Maria! Oi Maria! Aqui está o link para assinar: https://apex.resonateai.online/join/pt/pay.html?src=igbr&lang=pt");
  t("no link tree page is ever put in the box", /\/(ig|igbr|fb|fbbr)\/?(\s|$)/.test(ta.value), false);
  c.btnByText(det, "All templates").click(); await c.flush();
  const panel = c.find(det, (n) => /ib-tpanel/.test(n.className));
  t("All templates opens a panel grouped by type, each with a one line preview of the filled text; retired ones are not offered", [c.all(panel, (n) => /ib-tg/.test(n.className)).map((n) => n.textContent), /Oi Maria!/.test(panel.textContent), /retired text/.test(panel.textContent)], [["Pricing and signup", "Thanks and follow up", "Support"], true, false]);
  // name dropped cleanly, pay link missing
  const hello = c.find(panel, (n) => n.tagName === "BUTTON" && /Hello then/.test(n.textContent));
  t("a template with {name} first and the name known is merged; the Portuguese text falls back to English when there is none", /Maria, we are on it\./.test(hello.textContent), true);
  // topic and assign
  const topicSel = c.find(det, (n) => n.tagName === "SELECT" && n.getAttribute("aria-label") === "Topic"), assignSel = c.find(det, (n) => n.tagName === "SELECT" && n.getAttribute("aria-label") === "Assign to");
  t("the topic select lists No topic and the active topics, the current one chosen; the assign select lists Unassigned and every staff person", [c.all(topicSel, (n) => n.tagName === "OPTION").map((o) => o.textContent), topicSel.value, c.all(assignSel, (n) => n.tagName === "OPTION").map((o) => o.textContent), assignSel.value], [["No topic", "Tech support", "Sales help"], "topic-sales-help", ["Unassigned", "Assign to Nicole (you)", "Assign to Pr. Rafa"], "rafa@x.test"]);
  topicSel.value = "topic-tech-support"; topicSel.fire("change"); await c.flush();
  t("choosing a topic posts it to the thread state route", c.posted.filter((p) => p[0] === "/api/bs/social/inbox/thread-state").map((p) => p[1]), [{ kind: "dm", id: "d1", topic_id: "topic-tech-support" }]);
  assignSel.value = "nicole@x.test"; assignSel.fire("change"); await c.flush();
  t("assigning to yourself uses the existing assign action", c.posted.filter((p) => /inbox\/assign$/.test(p[0])).map((p) => p[1]), [{ conversation_id: "d1", assigned: true }]);
  await c.flush();
  const assign2 = c.find(c.doc.nodes.inboxDetail, (n) => n.tagName === "SELECT" && n.getAttribute("aria-label") === "Assign to");
  assign2.value = "rafa@x.test"; assign2.fire("change"); await c.flush();
  const hp = c.find(c.doc.nodes.inboxDetail, (n) => n.id === "handTo");
  t("assigning to another person opens the hand off panel with that person chosen and a note box (a hand off alerts them, so it asks first); nothing is posted yet", [hp && hp.value, !!c.find(c.doc.nodes.inboxDetail, (n) => n.id === "handNote"), c.posted.filter((p) => /inbox\/handoff$/.test(p[0])).length], ["rafa@x.test", true, 0]);
  c.btnByText(c.doc.nodes.inboxDetail, "Hand off").click(); await c.flush();
  t("Hand off then posts the person, with the note optional", c.posted.filter((p) => /inbox\/handoff$/.test(p[0])).map((p) => p[1]), [{ conversation_id: "d1", to: "rafa@x.test" }]);
  // archive
  c.posted.length = 0;
  c.btnByText(c.doc.nodes.inboxDetail, "Archive").click(); await c.flush();
  t("Archive sets the conversation to done through the existing status route (never a delete)", c.posted.filter((p) => /inbox\/(status|delete)/.test(p[0])).map((p) => p[0].split("/").pop() + " " + JSON.stringify(p[1])), ['status {"conversation_id":"d1","status":"done"}']);
}

// ---- the key e, and typing -----------------------------------------------------------------------------------------------------------------------
{
  const c = boot();
  c.opened = { d3: { conversation: mkConv({ id: "d3", connection_id: "ig-en", language: "en", network: "instagram", customer_label: "Pastor Rafa" }), window_open: true, window_hours_left: 5, messages: [] } };
  await c.start();
  c.rows(c.boxes()[1])[2].click(); await c.flush();
  c.posted.length = 0;
  const typed = c.win.archiveKey({ key: "e", target: { tagName: "TEXTAREA" }, preventDefault() {} });
  const sel = c.win.archiveKey({ key: "e", target: { tagName: "SELECT" }, preventDefault() {} });
  const withCtrl = c.win.archiveKey({ key: "e", ctrlKey: true, target: { tagName: "BODY" }, preventDefault() {} });
  const other = c.win.archiveKey({ key: "x", target: { tagName: "BODY" }, preventDefault() {} });
  t("the key e does nothing while somebody types, in a select, with a modifier, or for another key", [typed, sel, withCtrl, other, c.posted.length], [false, false, false, false, 0]);
  const hit = c.win.archiveKey({ key: "e", target: { tagName: "BODY" }, preventDefault() {} }); await c.flush();
  t("the key e on an open item archives it (the existing status route)", [hit, c.posted.filter((p) => /inbox\/status$/.test(p[0])).map((p) => p[1])], [true, [{ conversation_id: "d3", status: "done" }]]);
  const c2 = boot(); await c2.start();
  t("with nothing open the key e does nothing", c2.win.archiveKey({ key: "e", target: { tagName: "BODY" }, preventDefault() {} }), false);
}

// ---- comment thread and mention panels --------------------------------------------------------------------------------------------------------------
{
  const c = boot(); await c.start();
  c.rows(c.boxes()[1])[0].click(); await c.flush();
  const det = c.doc.nodes.inboxDetail;
  t("a comment item opens its thread: every comment of that person on that post, newest first, with the same buttons as the Comments tab", [c.posted.filter((p) => p[0] === "/api/bs/social/inbox/comments/thread").map((p) => p[1]), c.find(det, (n) => n.className === "inbox-thread").children.map((b) => /Also change orders/.test(b.textContent) ? "new" : "old"), ["Reply", "Hide", "Delete the comment"].map((x) => !!c.btnByText(det, x)), !!c.btnByText(det, "Reply privately (5 days)")], [[{ id: "c1" }], ["new", "old"], [true, true, true], true]);
  const dsel = c.all(det, (n) => n.tagName === "SELECT").map((s) => s.getAttribute("aria-label"));
  t("a comment thread has the same Topic and Assign selects and an Archive button", [dsel, !!c.btnByText(det, "Archive")], [["Topic", "Assign to"], true]);
  c.btnByText(det, "Reply").click(); await c.flush();
  t("Reply opens the reply box with the saved reply buttons above it; an insert only fills the box", [!!c.find(det, (n) => n.id === "cxReply"), c.all(det, (n) => /ib-chip/.test(n.className)).length > 0], [true, true]);
  c.btnByText(det, "Thanks").click(); await c.flush();
  t("Thanks fills the comment reply box (English customer: English text; the name is Dave) and nothing is posted", [c.find(det, (n) => n.id === "cxReply").value, c.posted.filter((p) => /comments\/reply/.test(p[0])).length], ["Thank you Dave!", 0]);
  c.btnByText(det, "Archive").click(); await c.flush();
  t("Archive on a comment thread posts the archived mark to the thread state route (the thread key is the item id)", c.posted.filter((p) => /thread-state/.test(p[0])).map((p) => p[1]).pop(), { kind: "comment", id: "c1", archived: true });
  const m = boot(); await m.start();
  m.btnByText(m.tb(), "Mail").click(); await m.flush();
  const mrow = m.rows().filter((r) => /@tagger/.test(r.textContent))[0];
  mrow.click(); await m.flush();
  t("a mention opens with its text and the same buttons (Reply, Mark seen is not offered once it is opened and seen, Ignore)", [/Look at Apex!/.test(m.doc.nodes.inboxDetail.textContent), !!m.btnByText(m.doc.nodes.inboxDetail, "Reply"), !!m.btnByText(m.doc.nodes.inboxDetail, "Ignore"), m.posted.filter((p) => /mentions\/status/.test(p[0])).map((p) => p[1])], [true, true, true, [{ id: "m1", status: "seen" }]]);
}

// ---- translate: the split screen ---------------------------------------------------------------------------------------------------------------------
{
  const c = boot();
  c.opened = { d1: { conversation: mkConv({ id: "d1" }), window_open: true, window_hours_left: 20, messages: [
    { id: "m1", direction: "inbound", mid: "mid1", text: "Oi! Quanto custa?", attachments: [], created_at: iso(48) }, { id: "m2", direction: "out", text: "Olá!", sent_by: "rafa@x.test", attachments: [], created_at: iso(49) }] } };
  await c.start();
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const det = c.doc.nodes.inboxDetail;
  t("Translate asks for the mirror thread in the OTHER language (the customer writes Portuguese: English)", c.posted.filter((p) => p[0] === "/api/bs/social/inbox/translate/thread").map((p) => p[1]), [{ kind: "dm", id: "d1", target: "en" }]);
  const cols = c.all(det, (n) => n.className === "ib-col");
  t("a split screen: the ORIGINAL column with the real reply box and the Brazil flag, the MIRROR column with the United States flag, its own box and a Translate button", [cols.length, /Original, Portuguese \(Brazil\)/.test(cols[0].textContent), c.all(cols[0], (n) => /ib-flag-br/.test(n.className)).length > 0, !!c.find(cols[0], (n) => n.id === "replyText"), /Mirror, English/.test(cols[1].textContent), c.all(cols[1], (n) => /ib-flag-us/.test(n.className)).length > 0, !!c.find(cols[1], (n) => n.id === "mirrorReply"), !!c.btnByText(cols[1], "Translate")], [2, true, true, true, true, true, true, true]);
  t("the mirror shows the translated messages (newest first)", c.find(cols[1], (n) => n.className === "inbox-thread").children.map((b) => b.textContent.replace(/\s+/g, " ").trim().slice(0, 7)), ["[en] m2", "[en] m1"]);
  const mir = c.find(cols[1], (n) => n.id === "mirrorReply");
  mir.value = "Our plan is $49 a month."; mir.fire("input");
  const n0 = c.posted.length;
  c.btnByText(cols[1], "Translate").click(); await c.flush();
  const real = c.find(c.doc.nodes.inboxDetail, (n) => n.id === "replyText");
  t("pressing Translate puts the translation into the REAL reply box (to Portuguese) and sends nothing", [c.posted.slice(n0).filter((p) => p[0] === "/api/bs/social/inbox/translate").map((p) => p[1]), real.value, c.posted.slice(n0).filter((p) => /inbox\/reply/.test(p[0])).length], [[{ text: "Our plan is $49 a month.", target: "pt" }], "[tr] Our plan is $49 a month.", 0]);
  c.trPaused = true;
  c.find(c.doc.nodes.inboxDetail, (n) => n.id === "mirrorReply").value = "again";
  c.btnByText(c.find(c.doc.nodes.inboxDetail, (n) => n.className === "ib-split").children[1], "Translate").click(); await c.flush();
  t("when the daily cap is used up the page says Translation is paused for today", /Translation is paused for today\./.test(c.doc.nodes.inboxDetail.textContent), true);
  t("the \"I write in\" setting is gone (with two languages the mirror is always the other one): no own language select, the mirror of a Portuguese customer is English", [!!c.find(c.doc.nodes.inboxDetail, (n) => n.id === "ownLang"), /Mirror, English/.test(c.doc.nodes.inboxDetail.textContent)], [false, true]);
  c.btnByText(c.doc.nodes.inboxDetail, "Close translate").click(); await c.flush();
  t("Close translate returns to one column", c.all(c.doc.nodes.inboxDetail, (n) => n.className === "ib-col").length, 0);
}

// ---- the sheets: templates with pay links, topics and skills ---------------------------------------------------------------------------------------------
{
  const c = boot(); await c.start();
  c.btnByText(c.tb(), "Templates").click(); await c.flush();
  const sh = c.doc.nodes.ibSheet;
  t("the Templates sheet is an in page sheet that lists the saved replies by group, with quick and retire buttons, and never a Delete", [/Pricing and signup/.test(sh.textContent) && /Thanks and follow up/.test(sh.textContent) && /Support/.test(sh.textContent), !!c.btnByText(sh, "Remove quick"), !!c.btnByText(sh, "Restore"), c.all(sh, (n) => n.tagName === "BUTTON" && /Delete|Apagar/.test(n.textContent)).length, c.doc.nodes.ibSheetBg.className], [true, true, true, 0, "ib-sheetbg is-on"]);
  t("the pay link of each channel account is editable, showing the default as its hint", [c.all(sh, (n) => n.tagName === "INPUT" && /^pay-/.test(n.id)).map((n) => n.id), c.find(sh, (n) => n.id === "pay-ig-pt").getAttribute("placeholder")], [["pay-ig-en", "pay-ig-pt", "pay-fb-en"], "https://apex.resonateai.online/join/pt/pay.html?src=igbr&lang=pt"]);
  c.btnByText(sh, "Edit").click(); await c.flush();
  t("Edit loads a template into the form with its group and both texts", [c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplName").value, c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplEn").value, c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplPt").value], ["Send the pay link", "Hi {name}! Here is the link to subscribe: {pay_link}", "Oi {name}! Aqui está o link para assinar: {pay_link}"]);
  c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplNewGroup").value = "Billing";
  c.btnByText(c.doc.nodes.ibSheet, "Save changes").click(); await c.flush();
  t("Save posts the name, the new group, both texts and keeps quick and retired as they were", c.posted.filter((p) => p[0] === "/api/bs/social/inbox/templates/save").map((p) => p[1]), [{ id: "tpl-pay-link", title: "Send the pay link", text: "Hi {name}! Here is the link to subscribe: {pay_link}", group_name: "Billing", text_pt: "Oi {name}! Aqui está o link para assinar: {pay_link}", quick: true, retired: false }]);
  c.btnByText(c.doc.nodes.ibSheet, "Done").click(); await c.flush();
  t("Done closes the sheet", c.doc.nodes.ibSheetBg.className, "ib-sheetbg");
  c.btnByText(c.tb(), "New topic").click(); await c.flush();
  t("the topics sheet adds, renames and retires topics and says topics are a filter, not a lock", [!!c.find(c.doc.nodes.ibSheet, (n) => n.id === "topicNew"), !!c.btnByText(c.doc.nodes.ibSheet, "Rename"), !!c.btnByText(c.doc.nodes.ibSheet, "Retire"), /not a lock/.test(c.doc.nodes.ibSheet.textContent)], [true, true, true, true]);
  // pay link missing prompt
  const d = boot();
  d.opened = { d4: { conversation: mkConv({ id: "d4", connection_id: "fb-en", network: "facebook", language: "en", customer_label: "Tom Reilly", customer_name: "" }), window_open: true, window_hours_left: 5, messages: [] } };
  await d.start();
  d.rows(d.boxes()[3])[0].click(); await d.flush();
  d.btnByText(d.doc.nodes.inboxDetail, "Send pay link").click(); await d.flush();
  t("when the channel has no pay link the page says Set the pay link for <channel> first and inserts nothing", [/Set the pay link for Facebook English first/.test(d.doc.nodes.inboxDetail.textContent), d.find(d.doc.nodes.inboxDetail, (n) => n.id === "replyText").value], [true, ""]);
  d.btnByText(d.doc.nodes.inboxDetail, "Thanks").click(); await d.flush();
  t("an unknown customer name is dropped cleanly: 'Thank you {name}!' becomes 'Thank you!'", d.find(d.doc.nodes.inboxDetail, (n) => n.id === "replyText").value, "Thank you!");
}

// ---- remembered choices, skills --------------------------------------------------------------------------------------------------------------------------------
{
  const c = boot(); c.prefs = { view: "ml", organize: "1" }; await c.start();
  t("a saved view is used on the next visit and nothing is written on load", [c.boxes().length, c.posted.filter((p) => /prefs\/set/.test(p[0])).length], [1, 0]);
  const s = boot(); s.mySkills = ["topic-sales-help"]; await s.start();
  t("a person with skills sees the My skills switch, on by default, and the list asks for it", [s.find(s.tb(), (n) => n.id === "ibSkills").parentNode.hidden, s.find(s.tb(), (n) => n.id === "ibSkills").checked, /skills=1/.test(s.posted.filter((p) => /inbox\/items/.test(p[0]))[0][0])], [false, true, true]);
}

// ---- the client page: the same two views, nothing staff --------------------------------------------------------------------------------------------------------
{
  const c = boot({ client: true }); await c.start();
  const tb = c.tb();
  t("client mode: the two views and the organize switch, no Archived, no Templates, no New topic, no skills switch", [!!c.btnByText(tb, "Channels"), !!c.btnByText(tb, "Mail"), c.find(tb, (n) => n.tagName === "BUTTON" && /^Archived/.test(n.textContent)).hidden, c.find(tb, (n) => n.tagName === "BUTTON" && n.textContent === "Templates").hidden, c.find(tb, (n) => n.tagName === "BUTTON" && n.textContent === "New topic").hidden, c.find(tb, (n) => n.id === "ibSkills").parentNode.hidden], [true, true, true, true, true, true]);
  t("client mode draws only its own conversations; the staff assignment is not shown even when the list carries it", [c.rows().length, /Assigned to/.test(c.list().textContent), c.rows().some((r) => /is-assigned/.test(r.className))], [1, false, false]);
  t("client mode: no empty channel rows are added (only the one account with a conversation is a box, as before; the other accounts and YouTube stay out)", [c.boxes().length, /No messages yet/.test(c.list().textContent)], [1, false]);
  t("client mode calls no staff route (items, topics, staff, prefs, channel links, translate)", c.posted.filter((p) => /inbox\/(items|topics|staff|prefs|channel-links|translate|thread-state|skills)/.test(p[0])).length, 0);
  c.opened = { conversation: mkConv({ id: "d1" }), window_open: true, window_hours_left: 5, messages: [{ id: "m1", direction: "inbound", text: "hi 😀", attachments: [{ n: 0, type: "image", saved: true, content_type: "image/png" }], created_at: iso(1) }] };
  c.rows()[0].click(); await c.flush();
  const det = c.doc.nodes.inboxDetail;
  t("client mode panel: Collapse only (no topic, assign, translate, archive, templates); the emoji is text; a picture stays a plain note with no file route", [c.all(det, (n) => n.tagName === "SELECT").length, !!c.btnByText(det, "Collapse"), !!c.btnByText(det, "Translate"), !!c.btnByText(det, "Archive"), c.all(det, (n) => /ib-chip/.test(n.className)).length, /hi 😀/.test(det.textContent), c.files.length, /attachment \(image\/png\)/.test(det.textContent)], [0, true, false, false, 0, true, 0, true]);
}

// ---- review fixes: late answers, Load older, the sheet, the e key, the name rule --------------------------------------------------------------------------------
{
  // B1: an answer that comes back after the person opened another customer never touches the new panel
  const c = boot(); c.more = null;
  c.opened = { d1: { conversation: mkConv({ id: "d1", customer_label: "Maria Souza" }), window_open: true, window_hours_left: 20, messages: [{ id: "m1", direction: "inbound", mid: "mid1", text: "MARIA THREAD TEXT", attachments: [], created_at: iso(48) }] },
    d4: { conversation: mkConv({ id: "d4", connection_id: "fb-en", network: "facebook", language: "en", customer_label: "Tom Reilly", customer_name: "" }), window_open: true, window_hours_left: 5, messages: [{ id: "t1", direction: "inbound", mid: "mt1", text: "TOM THREAD TEXT", attachments: [], created_at: iso(5) }] } };
  await c.start();
  c.holdIf = (p, b) => /inbox\/open$/.test(p) && b && b.conversation_id === "d1";
  c.rows(c.boxes()[0])[0].click(); await c.flush();           // Maria's answer is held
  c.holdIf = null;
  c.rows(c.boxes()[3])[0].click(); await c.flush();           // Tom opens
  c.releases.splice(0).forEach((r) => r()); await c.flush();  // Maria's answer arrives last
  const det = c.doc.nodes.inboxDetail;
  t("B1: an open that answers late (Maria) does not replace the conversation the person opened last (Tom)", [/TOM THREAD TEXT/.test(det.textContent), /MARIA THREAD TEXT/.test(det.textContent), c.win.eval ? 0 : 0], [true, false, 0]);
  // a late translation never fills another customer's reply box
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const mir = c.find(c.doc.nodes.inboxDetail, (n) => n.id === "mirrorReply"); mir.value = "Written for Maria only"; mir.fire("input");
  c.holdIf = (p) => p === "/api/bs/social/inbox/translate";
  c.btnByText(c.find(c.doc.nodes.inboxDetail, (n) => n.className === "ib-split").children[1], "Translate").click(); await c.flush();
  c.holdIf = null;
  c.rows(c.boxes()[3])[0].click(); await c.flush();
  c.releases.splice(0).forEach((r) => r()); await c.flush();
  t("B1: a translation that returns after Tom was opened is dropped: Tom's reply box stays empty", [/TOM THREAD TEXT/.test(c.doc.nodes.inboxDetail.textContent), (c.find(c.doc.nodes.inboxDetail, (n) => n.id === "replyText") || {}).value], [true, ""]);
}
{
  // S1: Load older survives the 30 second refresh
  const c = boot(); c.more = "2026-12-30T19:00:00.000Z|zz"; await c.start();
  t("S1: Load older is offered when there is a next page", !!c.btnByText(c.list(), "Load older"), true);
  c.more = null;
  c.btnByText(c.list(), "Load older").click(); await c.flush();
  t("S1: the older item is added", c.rows().some((r) => /Older Person/.test(r.textContent)), true);
  await c.win.loadInbox(true); await c.flush();
  t("S1: the 30 second refresh keeps the older item and does not ask for the counts again", [c.rows().some((r) => /Older Person/.test(r.textContent)), c.posted.filter((p) => /inbox\/items/.test(p[0])).pop()[0].includes("nocounts=1")], [true, true]);
  await c.win.loadInbox(); await c.flush();
  t("S1: a refresh the person asked for starts again from the first page", c.rows().some((r) => /Older Person/.test(r.textContent)), false);
}
{
  // S2: a refused save does not empty the sheet; S5: the e key in another tab; S8: the name rule; S6 default
  const c = boot(); await c.start();
  c.btnByText(c.tb(), "Templates").click(); await c.flush();
  c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplName").value = "My new reply";
  c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplPt").value = "Texto em português";
  c.btnByText(c.doc.nodes.ibSheet, "Add template").click(); await c.flush();
  t("S2: a missing English text is said in the sheet and what was typed stays", [/Add a name and the English text first/.test(c.doc.nodes.ibSheet.textContent), c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplName").value, c.find(c.doc.nodes.ibSheet, (n) => n.id === "tplPt").value], [true, "My new reply", "Texto em português"]);
  const e = boot();
  e.opened = { d3: { conversation: mkConv({ id: "d3", connection_id: "ig-en", language: "en" }), window_open: true, window_hours_left: 5, messages: [] } };
  await e.start();
  e.rows(e.boxes()[1])[2].click(); await e.flush();
  await e.win.cxShow("comments"); await e.flush(); e.posted.length = 0;
  t("S5: the key e in the Comments tab does not archive the conversation left open under Messages", [e.win.archiveKey({ key: "e", target: { tagName: "BODY" }, preventDefault() {} }), e.posted.filter((p) => /inbox\/status/.test(p[0])).length], [false, 0]);
  const n = boot();
  n.opened = { d4: { conversation: mkConv({ id: "d4", connection_id: "fb-en", network: "facebook", language: "en", customer_label: "Tom Reilly", customer_name: "" }), window_open: true, window_hours_left: 5, messages: [] } };
  await n.start();
  n.rows(n.boxes()[3])[0].click(); await n.flush();
  n.btnByText(n.doc.nodes.inboxDetail, "All templates").click(); await n.flush();
  const panelText = n.find(n.doc.nodes.inboxDetail, (x) => /ib-tpanel/.test(x.className)).textContent.replace(/\s+/g, " ");
  t("S8: with no name a comma before it goes too (Thanks, {name}! becomes Thanks!), a leading name and its comma go and the sentence starts with a capital", [/Thanks! See you\./.test(panelText), /Thanks,!/.test(panelText), /We are on it\./.test(panelText), /Thank you!/.test(panelText)], [true, false, true, true]);
  const f = boot({ role: "developer" }); await f.start();
  t("S6: a developer, like everyone, starts on All channels (no language filter in the first request)", [f.posted[0][0], f.rows().length], ["/api/bs/social/inbox", 6]);
  const r = boot({ role: "rafa" }); await r.start();
  t("S6: Pr. Rafa too", r.posted[0][0], "/api/bs/social/inbox");
}

// ---- the date rule --------------------------------------------------------------------------------------------------------------------------------------------------
{
  const c = boot({ items: [item({ id: "oct", at: "2026-10-01T16:00:00.000Z", preview: "an October message", unread: 1 })] }); await c.start();
  t("October 1 reads 10/01/2026 (day and month are not swapped)", /10\/01\/2026/.test(c.rows()[0].children[2].textContent), true);
  t("the page uses no day first or pt-BR date formatting", [/toLocaleDateString|"pt-BR"|'pt-BR'|toISOString\(\)\.slice/.test(script)], [false]);
}

// ---- translate on the device (Chrome's Translator) and the server switch OFF (2027-01-02) -----------------------------------------------------
const OPENED_TR = { d1: { conversation: mkConv({ id: "d1" }), window_open: true, window_hours_left: 20, messages: [
  { id: "m1", direction: "inbound", mid: "mid1", text: "Oi! Quanto custa?", attachments: [], created_at: iso(48) }, { id: "m2", direction: "out", text: "Olá!", sent_by: "rafa@x.test", attachments: [], created_at: iso(49) }] } };
{
  // device translation works: the words are translated in the browser, NO translate route is called at all
  const c = boot(); c.opened = OPENED_TR; await c.start();
  const made = [], said = [];
  c.win.Translator = { availability: async (o) => { made.push(["availability", o.sourceLanguage, o.targetLanguage]); return "available"; },
    create: async (o) => { made.push(["create", o.sourceLanguage, o.targetLanguage]); return { translate: async (x) => { said.push(x); return "[dev " + o.targetLanguage + "] " + x; } }; } };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const cols = c.all(c.doc.nodes.inboxDetail, (n) => n.className === "ib-col");
  t("on device: the Portuguese customer's thread is translated in the browser pt to en, newest first, with no server translate call", [made[0], c.find(cols[1], (n) => n.className === "inbox-thread").children.map((b) => b.textContent.replace(/\s+/g, " ").trim().slice(0, 14).trim()), c.posted.filter((p) => /inbox\/translate/.test(p[0])).length], [["availability", "pt", "en"], ["[dev en] Olá!", "[dev en] Oi! Q"], 0]);
  const mir = c.find(cols[1], (n) => n.id === "mirrorReply"); mir.value = "Our plan is $49 a month."; mir.fire("input");
  c.btnByText(cols[1], "Translate").click(); await c.flush();
  t("on device: the typed reply is translated en to pt in the browser into the REAL reply box, nothing posted to any translate or reply route", [made[made.length - 1], c.find(c.doc.nodes.inboxDetail, (n) => n.id === "replyText").value, c.posted.filter((p) => /inbox\/(translate|reply)/.test(p[0])).length], [["create", "en", "pt"], "[dev pt] Our plan is $49 a month.", 0]);
}
{
  // the DEFAULT page (server translation constant OFF) in a browser with no Translator: calm message, ZERO posts to any translate route, typed words go nowhere
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; await c.start();
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const msg = "Translation runs on your device. It is not available on this browser. Try Chrome on a computer.";
  t("no Translator and the server off: the calm English message shows, not a raw error", [c.doc.nodes.inboxDetail.textContent.indexOf(msg) >= 0, /did not work|No connection/.test(c.doc.nodes.inboxDetail.textContent)], [true, false]);
  const cols = c.all(c.doc.nodes.inboxDetail, (n) => n.className === "ib-col");
  const mir = c.find(cols[1], (n) => n.id === "mirrorReply"); mir.value = "PRIVATE WORDS"; mir.fire("input");
  c.btnByText(cols[1], "Translate").click(); await c.flush();
  t("default page, no Translator: NO request to any translate route at all (not even the thread one), typed words are in no request, the calm message shows", [c.posted.filter((p) => /inbox\/translate/.test(p[0])).length, JSON.stringify(c.posted).indexOf("PRIVATE WORDS"), c.serverCalls || 0, c.doc.nodes.inboxDetail.textContent.indexOf(msg) >= 0], [0, -1, 0, true]);
  c.en = false; c.btnByText(c.doc.nodes.inboxDetail, "Close translate") || 0;
}
{
  // Portuguese wording
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; c.en = false; await c.start();
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Traduzir").click(); await c.flush();
  t("Portuguese: the calm message is in Portuguese", /A tradução roda no seu aparelho\. Ela não está disponível neste navegador\. Tente o Chrome em um computador\./.test(c.doc.nodes.inboxDetail.textContent), true);
}
{
  // the pair is unavailable on the device: falls to the server, which is off: the calm message
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; await c.start();
  c.win.Translator = { availability: async () => "unavailable", create: async () => { throw new Error("must not be called"); } };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  t("Translator says unavailable for the pair: create is never called and the calm message shows", /Translation runs on your device/.test(c.doc.nodes.inboxDetail.textContent), true);
}
{
  // the device translate itself fails: a named, calm message (not silence)
  const c = boot(); c.opened = OPENED_TR; await c.start();
  c.win.Translator = { availability: async () => "available", create: async () => ({ translate: async () => { throw new Error("model crashed"); } }) };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  t("device translate() throws: the page says the translation on the device did not work, and posts nothing", [/The translation on your device did not work\. Try again\./.test(c.doc.nodes.inboxDetail.textContent), c.posted.filter((p) => /inbox\/translate/.test(p[0])).length], [true, 0]);
}
{
  // fallback constant ON (a later submission) but the Worker switch OFF: the server answers 503 server_off once, the calm message shows, typed text is posted never after that
  const c = boot(); c.opened = OPENED_TR; c.serverOff = true; await c.start();
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const cols = c.all(c.doc.nodes.inboxDetail, (n) => n.className === "ib-col");
  const mir = c.find(cols[1], (n) => n.id === "mirrorReply"); mir.value = "PRIVATE WORDS"; mir.fire("input");
  c.btnByText(cols[1], "Translate").click(); await c.flush();
  t("constant ON, Worker OFF: the thread route is asked once (ids only), the typed words are never posted, the calm message shows", [c.posted.filter((p) => p[0] === "/api/bs/social/inbox/translate/thread").length, JSON.stringify(c.posted).indexOf("PRIVATE WORDS"), c.serverCalls, /Translation runs on your device/.test(c.doc.nodes.inboxDetail.textContent)], [1, -1, 1, true]);
}
{
  // create() refused without a click (NotAllowedError): an accurate message, not "not available"
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; await c.start();
  c.win.Translator = { availability: async () => "downloadable", create: async () => { const e = new Error("needs a click"); e.name = "NotAllowedError"; throw e; } };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  const x = c.doc.nodes.inboxDetail.textContent;
  t("NotAllowedError on create: the page says to press Translate again, not that translation is unavailable", [/Press Translate again/.test(x), /not available on this browser/.test(x)], [true, false]);
}
{
  // the "getting the language ready" note shows while the pack downloads
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; await c.start();
  let release; const gate = new Promise((r) => { release = r; });
  c.win.Translator = { availability: async () => "downloadable", create: async () => { await gate; return { translate: async (x) => "[dev] " + x }; } };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  t("while the language downloads the note Getting the language ready shows", /Getting the language ready on your device/.test(c.doc.nodes.inboxDetail.textContent), true);
  release(); await c.flush();
  t("after the download the note is gone and the mirror is filled", [/Getting the language ready/.test(c.doc.nodes.inboxDetail.textContent), /\[dev\] Olá!/.test(c.doc.nodes.inboxDetail.textContent)], [false, true]);
}
{
  // staff outbound text: one already in the staff (mirror) language is shown as it is; the customer's words are translated from the customer's language
  const c = boot({ serverTr: false }); c.opened = OPENED_TR; await c.start();
  const calls = [];
  c.win.Translator = { availability: async () => "available", create: async (o) => ({ translate: async (x) => { calls.push([o.sourceLanguage, o.targetLanguage, x]); return "[dev] " + x; } }) };
  c.win.LanguageDetector = { create: async () => ({ detect: async (x) => [{ detectedLanguage: /Hello/.test(x) ? "en" : "pt", confidence: 0.9 }] }) };
  c.opened = { d1: { conversation: mkConv({ id: "d1" }), window_open: true, window_hours_left: 20, messages: [
    { id: "m1", direction: "inbound", mid: "mid1", text: "Oi! Quanto custa?", attachments: [], created_at: iso(48) }, { id: "m2", direction: "out", text: "Hello, it is $49", sent_by: "rafa@x.test", attachments: [], created_at: iso(49) }, { id: "m3", direction: "out", text: "Olá, custa 49", sent_by: "rafa@x.test", attachments: [], created_at: iso(50) }] } };
  c.rows(c.boxes()[0])[0].click(); await c.flush();
  c.btnByText(c.doc.nodes.inboxDetail, "Translate").click(); await c.flush();
  t("staff text detected as English (the mirror) is not run through pt to en; Portuguese customer and staff text is translated pt to en", calls.map((x) => x[0] + ">" + x[1] + ":" + x[2].slice(0, 5)), ["pt>en:Olá, ", "pt>en:Oi! Q"]);
}

out("\n" + (fails ? fails + " FAILED" : "all passed"));
process.exit(fails ? 1 : 0);
