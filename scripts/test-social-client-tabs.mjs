// The portal's three social tabs: who sees them, that each screen has ONE implementation with one setting
// (social-client-mode.js), and that client mode draws no staff only control.   node scripts/test-social-client-tabs.mjs
import vm from "node:vm";
import { readdirSync } from "node:fs";
import { t, finish, read, here } from "./social-scheduler-test-kit.mjs";
import { SOCIAL_CLIENT_BUSINESSES } from "../worker/social-business.mjs";
import { PORTAL_SOCIAL_ROUTES } from "../worker/social-portal.mjs";

const portal = read("portal.html");
const PAGES = { socialstats: "social.html", socialcalendar: "social-calendar.html", socialinbox: "social-inbox.html" };

// ---- the one list, twice: the portal's gates and the Worker's list --------------------------------------------------
const gates = {};
for (const m of portal.matchAll(/^\s*(socialstats|socialcalendar|socialinbox):\s*(\[[^\]]*\])/gm)) { gates[m[1]] = JSON.parse(m[2]); }
t("PORTAL_TAB_GATES holds the three social gates and each equals SOCIAL_CLIENT_BUSINESSES", [Object.keys(gates).sort(), Object.values(gates).every((l) => JSON.stringify(l) === JSON.stringify(SOCIAL_CLIENT_BUSINESSES)), SOCIAL_CLIENT_BUSINESSES], [["socialcalendar", "socialinbox", "socialstats"], true, ["test-client-temp-001"]]);

// ---- who sees the tabs: the portal's own code, run for different sessions ------------------------------------------------
const slice = (a, b) => portal.slice(portal.indexOf(a), portal.indexOf(b, portal.indexOf(a)));
function session(o) {
    const ctx = Object.assign({ window: { addEventListener() {}, innerWidth: 400 }, document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll: () => [] }, localStorage: { getItem: () => null, setItem: () => {} }, clientId: "test-client-temp-001",
        isSeller: () => false, isLead: () => false, anyIncompleteAssigned: () => false, anyPendingEntries: () => false, gmAttentionBadgeCount: () => 0, ritmoDeprioritized: () => false }, o || {});
    vm.createContext(ctx);
    vm.runInContext(slice("var LOCKED_PREVIEWS = [", "];") + "];\n" + slice("var PORTAL_TABS = [", "function populateMobileDock()") + (o && o.staffSeat ? "\n;portalLoginRole = 'staff';" : "") + "\n;this.out = { tabs: portalTabs().map(function (x) { return x.tab; }), groups: portalGroups().map(function (g) { return g.tab; }), dock: portalDockTabs().map(function (g) { return g.tab; }) };", ctx);
    return ctx.out;
}
const social = (list) => list.filter((x) => /^social|grp-social/.test(x));
const mine = session();
t("the test client's owner sees the three tabs, in one Social group, on the dock", [social(mine.tabs), social(mine.groups), social(mine.dock)], [["socialstats", "socialcalendar", "socialinbox"], ["grp-social"], ["grp-social"]]);
for (const [name, o] of [["another client", { clientId: "some-real-client" }], ["a client called apex", { clientId: "apex" }], ["a session with no client id", { clientId: undefined }], ["a salesperson of the test client", { isSeller: () => true }], ["a staff seat of the test client", { staffSeat: true, portalLoginRole: "staff" }], ["a lead", { isLead: () => true }]]) {
    const s = session(o);
    t(name + " sees no social tab, no Social group and nothing on the dock", [social(s.tabs), social(s.groups), social(s.dock)], [[], [], []]);
}
t("the tab entries carry both languages, with accents", ["N\\u00fameros sociais", "Social numbers", "Calend\\u00e1rio de posts", "Post calendar", "Caixa social", "Social inbox", "N&uacute;meros sociais", "Calend&aacute;rio de posts"].filter((x) => !portal.includes(x)), []);
t("each tab has its (empty) panel, is in the list switchTab hides, and its frame is made only when the tab is opened", [["tabSocialstats", "tabSocialcalendar", "tabSocialinbox"].filter((id) => !new RegExp('<div id="' + id + '" hidden></div>').test(portal)), /"Socialstats", "Socialcalendar", "Socialinbox"/.test(portal), /if \(SOCIAL_FRAMES\[tab\]\) \{ loadSocialFrame\(tab\); \}/.test(portal), (portal.match(/<iframe/g) || []).length], [[], true, true, 0]);

// ---- one implementation per screen: nothing of the screens is copied into the portal ----------------------------------------
t("portal.html holds no second copy of a social screen (no screen logic, no social API path)", ["INBOX-START", "CALENDAR-START", "SOCIAL-START", "function renderDetail", "function cardHtml", "function openSheet", "function loadInbox", "/api/bs/social", "/api/portal/social", "inboxSplit", "socialGrid"].filter((x) => portal.includes(x)), []);
t("the portal frames exactly the three pages, in client mode", [Object.fromEntries(Array.from(portal.matchAll(/(socialstats|socialcalendar|socialinbox): "([a-z-]+\.html)"/g)).map((m) => [m[1], m[2]])), /"\?portal=1&lang="/.test(portal)], [PAGES, true]);
const rootFiles = readdirSync(here("./")).filter((f) => /\.(html|js)$/.test(f));
t("the client API prefix is written in ONE file", rootFiles.filter((f) => read(f).includes("/api/portal/social")), ["social-client-mode.js"]);
t("only the three screens load the setting file, each before its own script and with a version stamp", rootFiles.filter((f) => /<script src="social-client-mode\.js\?v=\d+"><\/script>/.test(read(f))).sort(), Object.values(PAGES).sort());
for (const [tab, page] of Object.entries(PAGES)) {
    const src = read(page);
    t(page + ": one setting (CLIENT_MODE from SocialMode), the token and the path go through it, the connect panel has its place", [/var CLIENT_MODE = typeof SocialMode !== "undefined" && !!SocialMode\.client;/.test(src), (src.match(/var CLIENT_MODE/g) || []).length, /window\.SocialMode\.token\(\)/.test(src), /path = window\.SocialMode\.path\(path\)/.test(src), /<div id="socialConnect" hidden><\/div>/.test(src), /if \(window\.SocialMode && window\.SocialMode\.client\) \{ clientInit\(\); return; \}/.test(src), src.indexOf("social-client-mode.js") < src.indexOf("var WORKER_URL")], [true, 1, true, true, true, true, true]);
    t(page + ": every call still names the staff path once (the setting turns it into the client path); no copy of the calls", [/\/api\/portal\/social/.test(src), /\/api\/bs\/social/.test(src)], [false, true]);
}

// ---- the setting itself, run as staff and as a client ------------------------------------------------------------------------
function mode(search, token) {
    const listeners = {};
    const node = () => ({ classList: { add() {}, remove() {}, contains: () => true }, appendChild() {}, replaceChildren() {}, setAttribute() {}, addEventListener() {}, hidden: true });
    const cls = [];
    const ctx = { window: { location: { search, origin: "https://apex.resonateai.online" }, localStorage: { getItem: (k) => (k === "apex_client_token" ? token : null) }, addEventListener: (k, f) => { listeners[k] = f; } },
        document: { documentElement: { classList: { add: (c) => cls.push(c) } }, body: node(), getElementById: () => null, createElement: node, dispatchEvent() {}, addEventListener() {} }, fetch: async () => { throw new Error("no network in this test"); }, CustomEvent: function () {} };
    ctx.window.window = ctx.window;
    vm.createContext(ctx);
    vm.runInContext(read("social-client-mode.js"), ctx);
    return { m: ctx.window.SocialMode, cls };
}
const asStaff = mode("", "tok"), asClient = mode("?portal=1&lang=en", "tok"), half = mode("?xportal=1", "tok"), noToken = mode("?portal=1", null);
t("opened by staff: staff mode, every path unchanged, the client token is never read", [asStaff.m.client, asStaff.m.staff, asStaff.m.path("/api/bs/social/inbox/reply"), asStaff.m.token(), asStaff.cls], [false, true, "/api/bs/social/inbox/reply", null, []]);
t("opened inside the portal: client mode, every social path becomes the client path, nothing else is touched", [asClient.m.client, asClient.m.staff, asClient.m.path("/api/bs/social"), asClient.m.path("/api/bs/social/inbox/reply"), asClient.m.path("/api/bs/social/media/part?id=a&n=1"), asClient.m.path("/api/role"), asClient.m.token(), asClient.cls], [true, false, "/api/portal/social", "/api/portal/social/inbox/reply", "/api/portal/social/media/part?id=a&n=1", "/api/role", "tok", ["social-client"]]);
t("only the exact portal=1 switches the mode; with no portal session nothing is sent", [half.m.client, noToken.m.client, noToken.m.token()], [false, true, null]);
// every path a screen calls in client mode exists on the Worker's client list, or is never called in client mode
const known = new Set(PORTAL_SOCIAL_ROUTES.map((r) => r[1]));
const staffOnlyCalls = ["/inbox/pictures/refresh", "/inbox/setup", "/inbox/typing", "/inbox/send-file", "/inbox/templates", "/inbox/collab", "/inbox/collab/check", "/inbox/collab/answer", "/inbox/profile", "/inbox/mentions/reply", "/inbox/file/", "/inbox/", "/note", "/note/remove", "/hand", "/hand/remove", "/youtube/start", "/youtube/disconnect", "/posts/duplicate", "/posts/mark-posted", "/posts/media/",
    // the inbox redesign (2026-12-31): staff only routes, never called in client mode (the next test checks each is behind the setting)
    "/inbox/items", "/inbox/prefs", "/inbox/prefs/set", "/inbox/topics", "/inbox/topics/save", "/inbox/topics/retire", "/inbox/skills", "/inbox/skills/set", "/inbox/channel-links", "/inbox/channel-links/set", "/inbox/staff", "/inbox/staff-avatar/", "/inbox/translate", "/inbox/translate/thread", "/inbox/status", "/inbox/templates/save", "/inbox/thread-state", "/inbox/comments/thread"];
const called = new Set();
for (const page of Object.values(PAGES)) { for (const m of read(page).matchAll(/"\/api\/bs\/social([a-z\/-]*)[?"]/g)) { called.add(m[1]); } }
t("every social path the screens call is a client route or one of the known staff only calls (" + called.size + " paths)", Array.from(called).filter((p) => !known.has(p) && !staffOnlyCalls.includes(p)).sort(), []);

// ---- client mode draws no staff only control (each is behind the one setting) ---------------------------------------------------
const guarded = (src, text, guard) => { const at = src.indexOf(text); if (at === -1) { return "missing: " + text; } const line = src.slice(src.lastIndexOf("\n", at) + 1, src.indexOf("\n", at)); const before = src.slice(Math.max(0, at - 3500), at); return guard.test(line) || guard.test(before) ? null : "not behind the setting: " + text; };
const inbox = read("social-inbox.html"), nums = read("social.html"), cal = read("social-calendar.html");
t("inbox: assign, done, hand off, spam, block, delete by person, the webhook button, quick reply buttons, send a file, saved replies, collab, the comments switch, delete a person's data and the mention reply are not drawn for a client", [
    guarded(inbox, '"Atribuir a mim", "Assign to me"', /if \(CLIENT_MODE\) \{ return; \}/), guarded(inbox, '"Marcar como spam", "Mark spam"', /if \(CLIENT_MODE\) \{ return; \}/), guarded(inbox, '"Apagar as mensagens desta pessoa", "Delete this person\'s messages"), "btn-line", function () { askConfirm', /if \(CLIENT_MODE\) \{ return; \}/),
    guarded(inbox, '"Ligar o webhook", "Turn on the webhook"', /!CLIENT_MODE/), guarded(inbox, "form.appendChild(qin)", /!CLIENT_MODE/), guarded(inbox, "actions.appendChild(fi)", /!CLIENT_MODE/),
    guarded(inbox, 'apiFetch("/api/bs/social/inbox/templates")', /if \(CLIENT_MODE\)/), guarded(inbox, 'apiFetch("/api/bs/social/inbox/collab")', /if \(CLIENT_MODE\)/), guarded(inbox, 'apiFetch("/api/bs/social/inbox/collab/check"', /if \(CLIENT_MODE\)/),
    guarded(inbox, '"Desligar os comentários desta publicação"', /!CLIENT_MODE/), guarded(inbox, '"Apagar os dados desta pessoa", "Delete this person\'s data"), "btn-line"', /!CLIENT_MODE/), guarded(inbox, 'cx.mention = cx.mention === m.id', /!CLIENT_MODE/),
    guarded(inbox, '"Baixar anexo", "Download attachment"', /a\.saved && CLIENT_MODE/),
    guarded(inbox, '"Fechar tradução", "Close translate"', /if \(!CLIENT_MODE\) \{/), guarded(inbox, "top.appendChild(topicSelect(i))", /if \(!CLIENT_MODE\) \{/), guarded(inbox, "top.appendChild(assignSelect(i))", /if \(!CLIENT_MODE\) \{/), guarded(inbox, '"Mover para a entrada", "Move to inbox"', /if \(!CLIENT_MODE\) \{/),
    guarded(inbox, "form.appendChild(templateChips(i))", /!CLIENT_MODE/), guarded(inbox, 'apiFetch("/api/bs/social/inbox/items"', /CLIENT_MODE \|\| !state\.data/), guarded(inbox, 'get("/api/bs/social/inbox/topics")', /if \(CLIENT_MODE\)/), guarded(inbox, 'get("/api/bs/social/inbox/staff")', /if \(CLIENT_MODE\)/), guarded(inbox, 'get("/api/bs/social/inbox/channel-links")', /if \(CLIENT_MODE\)/), guarded(inbox, 'post("/api/bs/social/inbox/prefs/set"', /if \(CLIENT_MODE\)/),
    /tb\.sAr\.hidden = CLIENT_MODE;/.test(inbox) ? null : "archive hidden for a client", /tb\.tpl\.hidden = CLIENT_MODE; tb\.topic\.hidden = CLIENT_MODE;/.test(inbox) ? null : "templates and topics hidden for a client", /var box = document\.getElementById\("inboxQuick"\);\n\s*if \(CLIENT_MODE\) \{ return; \}/.test(inbox) ? null : "the staff shortcuts"
].filter(Boolean), []);
t("numbers: hand entered numbers, Our notes, the STAFF YouTube connect and Apex's website visits are not drawn for a client (the client's own connected channel shows YouTube's numbers and videos only)", [
    guarded(nums, '"Adicionar número à mão", "Add a number by hand"', /!CLIENT_MODE/), /if \(CLIENT_MODE\) \{ return h \+ '<\/div>' \+ \(c\.network === "youtube" \? ytPeriodHtml\(c\) : ""\) \+ postsHtml\(c\) \+ '<\/article>'; \}\n\s*return h \+ '<\/div>' \+ youtubeHtml\(c\) \+ ytPeriodHtml\(c\) \+ notesHtml\(c\) \+ postsHtml\(c\)/.test(nums) ? null : "notes and the staff YouTube connect", /!state\.data \|\| \(typeof SocialMode !== "undefined" && SocialMode\.client\)\) \{ return; \}/.test(nums) ? null : "visits",
    /<div id="visits" class="social-top staff-only">/.test(nums) ? null : "visits box", /<a class="sc-go staff-only" href="social-inbox\.html">/.test(nums) ? null : "staff links"
].filter(Boolean), []);
t("calendar: duplicate, mark as posted, the staff YouTube reconnect and the staff link are not drawn for a client; the YouTube pill is drawn only for the client's own connected channel", [
    guarded(cal, 't("Duplicar", "Duplicate")', /!CLIENT_MODE/), guarded(cal, 't("Saiu", "It went out")', /!CLIENT_MODE/), /if \(CLIENT_MODE && c === "yt" && !acct\) \{/.test(cal) ? null : "YouTube pill", (cal.match(/allowYoutubePosting\(a\.id/g) || []).length === 2 && (cal.match(/a\.network === "youtube" && CLIENT_MODE/g) || []).length === 2 ? null : "staff YouTube reconnect", /<a class="sc-link staff-only" href="social\.html">/.test(cal) ? null : "staff link"
].filter(Boolean), []);
const css = read("bs.css");
t("the shared style sheet hides the staff header, the staff menu and staff-only pieces in client mode, and client-only pieces from staff", [/html\.social-client #appHeader,\s*html\.social-client #navSidebar,\s*html\.social-client \.staff-only \{ display: none; \}/.test(css), /html:not\(\.social-client\) \.client-only \{ display: none; \}/.test(css)], [true, true]);

// ---- words, pop ups, text safety ---------------------------------------------------------------------------------------------
const modeSrc = read("social-client-mode.js");
const pairs = Array.from(modeSrc.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g));
t("every sentence of the connect panel exists in Portuguese and English (" + pairs.length + " pairs), and the Portuguese carries its accents", [pairs.length > 20, pairs.filter((p) => !p[1].trim() || !p[2].trim()).length, ["Conexão", "página", "não", "Você", "Disponível".toLowerCase(), "permissão", "já"].filter((w) => !modeSrc.includes(w)), /\b(nao|conexao|pagina|voce|permissao|numeros|comentarios)\b/i.test(pairs.map((p) => p[1]).join(" "))], [true, 0, [], false]);
t("the confirmation is in the page and its buttons say what they do", ['"Sim, desconectar e apagar", "Yes, disconnect and delete"', '"Manter conectado", "Keep it connected"', "Posts already published stay on your Facebook and Instagram."].filter((x) => !modeSrc.includes(x)), []);
const changed = ["social-client-mode.js", "social.html", "social-inbox.html", "social-calendar.html"];   // portal.html: scripts/test-no-popups-portal.mjs and scripts/check-no-popups.sh
t("no browser pop up in the setting file and the three screens", changed.filter((f) => /(^|[^A-Za-z0-9_.])(confirm|alert|prompt)\s*\(/.test(read(f).replace(/\/\/.*$/gm, "").replace(/askConfirm\(|isConfirm\(/g, "X("))), []);
t("the connect panel writes names and messages as text only, sends nothing in an address but the opaque pending id, and loads nothing from outside", [/innerHTML|insertAdjacentHTML|document\.write|outerHTML/.test(modeSrc), /<script|googleapis|gstatic|analytics|hotjar|clarity/i.test(modeSrc), (modeSrc.match(/encodeURIComponent\(back\)/g) || []).length, /r\.body\.url\.indexOf\("https:\/\/www\.facebook\.com\/"\) !== 0/.test(modeSrc)], [false, false, 1, true]);
t("no new fixed inline style and no new colour in the portal for the tabs (classes only: the frame's look is in portal-ui.css)", [/social-frame[^\n]*style=|f\.style\./.test(portal), /html\.portal-ui \.social-frame \{[^}]*\}/.test(read("portal-ui.css")), /#[0-9a-fA-F]{3,6}/.test((read("portal-ui.css").match(/html\.portal-ui \.social-frame[^}]*\}/) || [""])[0])], [false, true, false]);
finish();
