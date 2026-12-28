// The Apex Instagram feed on the staff Promo materials page: GET
// /api/bs/instagram (staff only, the partner feed's function and cache) and the
// page section. Real code evaled from worker/index.js and bs-promo.html.
//
//   node scripts/test-bs-promo-instagram.mjs
import { readFileSync } from "node:fs";
import vm from "node:vm";

const here = (p) => new URL("../" + p, import.meta.url);
const worker = readFileSync(here("worker/index.js"), "utf8");
const page = readFileSync(here("bs-promo.html"), "utf8");
const partner = readFileSync(here("partner.html"), "utf8");

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label +
    (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
function slice(src, a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) { throw new Error("marker not found: " + (i < 0 ? a : b)); }
  return src.slice(i, j);
}

try {
  // ── server ────────────────────────────────────────────────────────────────
  let asUser = null, graph = 0;
  const store = new Map();
  const ctx = {
    console, Request, Response, URL,
    jsonOk: (o) => ({ status: 200, body: o }),
    jsonErr: (m, code) => ({ status: code, error: m }),
    authenticate: async () => asUser,
    caches: { default: { match: async (k) => (store.has(k.url) ? store.get(k.url).clone() : undefined), put: async (k, v) => { store.set(k.url, v); } } },
    fetch: async (url) => {
      graph++;
      const body = String(url).includes("/me/assigned_instagram_accounts")
        ? { data: [{ id: "222", username: "apexbusinesssystem" }] }
        : { data: [{ id: "1", media_type: "IMAGE", permalink: "https://www.instagram.com/p/AAA/", media_url: "https://cdn.test/a.jpg", caption: "Nova", timestamp: "2026-12-01T10:00:00+0000" }] };
      return new Response(JSON.stringify(body));
    }
  };
  vm.createContext(ctx);
  vm.runInContext(slice(worker, "function isAdminRole(user)", "// Rafa and Nicole, NOT Alice."), ctx);
  vm.runInContext(slice(worker, "function bsIsStaff(user)", "\n"), ctx);
  vm.runInContext(slice(worker, "var AFF_IG_GRAPH", "// ---------------------------------------------------------------------------\n// Apple Wallet card"), ctx);
  vm.runInContext(slice(worker, "async function handleGetBsInstagram", "// PUT /api/bs/promos/:slug/:lang"), ctx);
  vm.runInContext(slice(worker, "function bsRoute(", "// ═══"), ctx);

  const env = { INSTAGRAM_ACCESS_TOKEN: "secret" };
  const call = () => ctx.bsRoute("/api/bs/instagram", "GET", { url: "https://x/api/bs/instagram" }, env);
  t("not signed in is 401", (await call()).status, 401);
  for (const role of ["client", "seller", "affiliate"]) {
    asUser = { role };
    t("role " + role + " is 403", (await call()).status, 403);
  }
  t("a refused caller never reaches Instagram", graph, 0);
  for (const role of ["alice", "rafa", "developer"]) {
    asUser = { role };
    const r = await call();
    t("staff " + role + " gets the posts", [r.status, r.body.ready, r.body.posts.length], [200, true, 1]);
  }
  const before = graph;
  const aff = await ctx.handleGetAffInstagram({}, env);
  t("staff and partners share one cache", [graph, aff.body.posts.length, store.size], [before, 1, 1]);
  t("only GET is routed", ctx.bsRoute("/api/bs/instagram", "POST", {}, env), null);

  // ── page ──────────────────────────────────────────────────────────────────
  const node = (tag) => ({
    tag, className: "", children: [], style: {}, attrs: {}, _text: "",
    set textContent(v) { this._text = String(v); this.children = []; },
    get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); },
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; }
  });
  const box = node("div");
  let en = false, copied = null, copyOk = true, opened = null, native = false, asked = null;
  let answer = { ok: true, json: async () => ({}) };
  const pc = {
    window: { apexOpenExternal: (u) => { opened = u; } },
    document: { createElement: node, getElementById: (id) => (id === "igBox" ? box : null) },
    isEn: () => en, t: (p, e) => (en ? e : p), nativeApp: () => native,
    copyText: (s, done) => { copied = s; done(copyOk); },
    apiFetch: async (p) => { asked = p; return answer; }
  };
  vm.createContext(pc);
  vm.runInContext(slice(page, "// IG-FEED-START", "// IG-FEED-END"), pc);
  const all = (n, f) => (f(n) ? [n] : []).concat(...n.children.map((c) => all(c, f)));
  const buttons = () => all(box, (n) => /\bap-btn\b/.test(n.className));

  const feed = { ready: true, profile_url: "https://www.instagram.com/apexbusinesssystem/", posts: [
    { id: "1", permalink: "https://www.instagram.com/p/AAA/", image: "https://cdn.test/a.jpg", caption: "<b>Nova</b>", date: "2026-12-01" }
  ] };
  answer = { ok: true, json: async () => feed };
  await pc.loadInstagram();
  t("page asks the staff endpoint", asked, "/api/bs/instagram");
  t("Portuguese buttons", buttons().map((b) => b.textContent), ["Abrir o Instagram da Apex", "Repostar no Instagram", "Copiar meu link e legenda"]);
  t("date and caption as text", all(box, (n) => /card-(meta|text)/.test(n.className)).map((n) => n.textContent), ["12/01/2026", "<b>Nova</b>"]);
  t("picture", all(box, (n) => n.tag === "img").map((n) => n.src), ["https://cdn.test/a.jpg"]);
  t("repost opens the post", [buttons()[1].href, buttons()[1].target, buttons()[1].onclick()], [feed.posts[0].permalink, "_blank", true]);
  native = true;
  t("in the app the link opens outside", [buttons()[1].onclick(), opened], [false, feed.posts[0].permalink]);
  buttons()[2].onclick();
  const st = () => all(box, (n) => /form-status/.test(n.className))[0];
  t("copy: caption and Portuguese website, no partner line", copied, "<b>Nova</b>\n\nhttps://apex.resonateai.online/join/pt/");
  t("copied message", st().textContent, "Copiado.");
  en = true; pc.renderInstagram();
  t("English buttons", buttons().map((b) => b.textContent), ["Open Apex on Instagram", "Repost on Instagram", "Copy my link and caption"]);
  copyOk = false; buttons()[2].onclick();
  t("the link follows the post's language, not the screen's", copied, "<b>Nova</b>\n\nhttps://apex.resonateai.online/join/pt/");
  t("failed copy message", [st().textContent, st().className], ["It could not be copied.", "form-status is-error"]);
  // two languages
  const langs = () => all(box, (n) => /\btab-btn\b/.test(n.className));
  const active = () => langs().filter((n) => /is-active/.test(n.className)).map((n) => n.textContent);
  const note = () => all(box, (n) => n.className === "card-note").map((n) => n.textContent);
  copyOk = true; native = false;
  const two = { ready: true, posts: feed.posts, profile_url: feed.profile_url, feeds: {
    pt: feed,
    en: { ready: true, profile_url: "https://www.instagram.com/apexbusinesssystem.en/", posts: [{ id: "9", permalink: "https://www.instagram.com/p/EN1/", image: "https://cdn.test/e.jpg", caption: "New", date: "2026-12-28" }] }
  } };
  answer = { ok: true, json: async () => two };
  en = false; await pc.loadInstagram();
  t("both languages are offered, Portuguese first on a Portuguese screen", [langs().map((b) => b.textContent), active()], [["Português", "English"], ["Português"]]);
  langs()[1].onclick();
  t("English shows the English post and profile", [active(), buttons()[0].href, buttons()[1].href], [["English"], two.feeds.en.profile_url, "https://www.instagram.com/p/EN1/"]);
  buttons()[2].onclick();
  t("an English post copies the English website", copied, "New\n\nhttps://apex.resonateai.online/join/");
  pc.igLang = null; en = true; pc.renderInstagram();
  t("an English screen starts on English", active(), ["English"]);
  two.feeds.en = { ready: false, posts: [] };
  pc.renderInstagram();
  t("English not connected: the screen starts on Portuguese", active(), ["Português"]);
  langs()[1].onclick();
  t("English not connected: says so, with no posts", [note(), buttons().length], [["Not available yet."], 0]);
  pc.igLang = null; en = true;

  answer = { ok: false };
  await pc.loadInstagram();
  t("a failed load says not available yet", box.textContent, "Not available yet.");

  answer = { ok: true, json: async () => ({ ready: true, profile_url: feed.profile_url, posts: [] }) };
  await pc.loadInstagram();
  t("ready with zero posts says no posts yet", note(), ["No posts yet."]);
  en = false; pc.renderInstagram();
  t("the same in Portuguese", note(), ["Ainda não há publicações."]);
  answer = { ok: true, json: async () => ({ ready: false, posts: [] }) };
  await pc.loadInstagram();
  t("ready false still says not available yet", box.textContent, "Ainda não disponível.");

  // the partner screen's own loader
  const pbox = node("div");
  let reply = null;
  const partnerCtx = {
    document: { getElementById: () => pbox },
    el: (tag, cls, text) => { const n = node(tag); if (cls) { n.className = cls; } if (text != null) { n.textContent = text; } return n; },
    t: (p, e) => e,
    pIsEn: () => true,
    pCall: async () => reply
  };
  vm.createContext(partnerCtx);
  vm.runInContext(slice(partner, "function pNotReady", "\n") + "\n" + slice(partner, "function pNoConnection", "\n") + "\n" + slice(partner, "function pLoadFailed", "\n") + "\n" + slice(partner, "function pLoadInstagram", "function pLoadPromos"), partnerCtx);
  const pnotes = (n) => (n.className === "card-note" ? [n.textContent] : []).concat(...n.children.map(pnotes));
  vm.runInContext("var pIgLang = null;", partnerCtx);
  for (const [label, r, want] of [
    ["partner: zero posts", { ok: true, data: { ready: true, posts: [] } }, "No posts yet."],
    ["partner: ready false", { ok: true, data: { ready: false, posts: [] } }, "Not available yet."],
    ["partner: failed load", { ok: false, data: {} }, "Could not load. Try again."]
  ]) {
    reply = r; partnerCtx.pLoadInstagram(); await new Promise((done) => setTimeout(done, 0));
    t(label, pnotes(pbox), [want]);
  }
  let pcopied = null;
  partnerCtx.fmtDate = (d) => d;
  partnerCtx.pCopy = (s) => { pcopied = s; };
  partnerCtx.pMe = { link: "https://x/pt", link_en: "https://x/en" };
  vm.runInContext(slice(partner, "function pCaption", "function pNotReady"), partnerCtx);
  const pfind = (cls) => all(pbox, (n) => new RegExp("\\b" + cls + "\\b").test(n.className));
  reply = { ok: true, data: { ready: true, posts: [], feeds: {
    pt: { ready: true, profile_url: feed.profile_url, posts: feed.posts },
    en: { ready: true, profile_url: "https://www.instagram.com/apexbusinesssystem.en/", posts: [{ id: "9", permalink: "https://www.instagram.com/p/EN1/", caption: "New" }] }
  } } };
  partnerCtx.pLoadInstagram(); await new Promise((done) => setTimeout(done, 0));
  t("partner: both languages are offered", pfind("inv-subtab").map((b) => b.textContent), ["Português", "English"]);
  pfind("inv-subtab")[1].onclick();
  pfind("ap-btn")[2].onclick();
  t("partner: an English post copies the English link and line", [pfind("ap-btn")[1].href, pcopied], ["https://www.instagram.com/p/EN1/", "New\n\nhttps://x/en\nI am an Apex partner."]);

  const words = ["Feed do Instagram", "Instagram feed", "Vídeos para postar", "Videos to post", "Abrir o Instagram da Apex", "Open Apex on Instagram", "Repostar no Instagram", "Repost on Instagram", "Copiar meu link e legenda", "Copy my link and caption", "Ainda não disponível.", "Not available yet.", "Ainda não há publicações.", "No posts yet."];
  t("every word is the partner screen's", words.filter((w) => !(partner.includes(w) && page.includes(w))), []);
  for (const [name, src] of [["staff", page], ["partner", partner]]) {
    t(name + ": feed tab first and open, videos tab hidden", [
      src.indexOf('id="subtabFeed"') > 0 && src.indexOf('id="subtabFeed"') < src.indexOf('id="subtabVideos"'),
      /class="inv-subtab active" id="subtabFeed"/.test(src),
      /id="panelVideos"[^>]* hidden>/.test(src),
      /id="panelFeed"[^>]* hidden/.test(src)
    ], [true, true, true, false]);
  }
  t("the post language tabs are inside the videos tab", page.indexOf('id="tabPt"') > page.indexOf('id="panelVideos"'), true);
  t("the feed is on the page and loaded", [page.includes('id="igBox"'), /loadPromo\(\);\s+loadInstagram\(\);/.test(page)], [true, true]);
  for (const f of ["www/bs-promo.html", "ios/App/App/public/bs-promo.html"]) {
    t(f + " matches", readFileSync(here(f), "utf8") === page, true);
  }
} catch (e) {
  fails++;
  console.log("FAIL  " + e.message);
}
console.log(fails ? "\n" + fails + " FAILED" : "\nAll passed");
process.exit(fails ? 1 : 0);
