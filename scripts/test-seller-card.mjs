// A salesperson's own digital business card, through the REAL Worker fetch on
// the in-memory live schema: who may make it, what the public routes show, and
// the signed Wallet pass (throwaway certificate; no real key is used or read).
//
//   node scripts/test-seller-card.mjs
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "./fixtures/d1-shim.mjs";
import { newBilling, check } from "./fixtures/billing-world.mjs";

const log = console.log; console.log = function (...a) { const s = a.join(" "); if (/^(PASS|FAIL)/.test(s)) { log(s); } };
console.error = function () {};

const dir = mkdtempSync(join(tmpdir(), "apex-seller-card-test-"));
const sh = (args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
sh(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=Test WWDR"]);
sh(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "pass.key", "-out", "pass.csr", "-subj", "/CN=Test Pass"]);
sh(["x509", "-req", "-in", "pass.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "pass.pem", "-days", "2"]);
const pem = (f) => readFileSync(join(dir, f), "utf8");

async function world(migrated) {
  const w = await newBilling({ migrations: ["migrations/2026-12-05_client_login_off.sql"].concat(migrated ? ["migrations/seller_card.sql"] : []) });
  await w.staff();
  const counts = {};
  w.counts = counts;
  w.env.CLAUDE_BUDGET = { idFromName: (n) => n, get: (n) => ({ check: async (kind) => { counts[n] = (counts[n] || 0) + 1; return { ok: counts[n] <= (w.cap[kind] || 1e9) }; } }) };
  w.cap = {};
  w.d.x("INSERT INTO clients (id, name, status, language) VALUES ('c1', 'Marlow Roofing', 'active', 'pt')");
  w.d.x("INSERT INTO gm_config (client_id, vendedores_json) VALUES ('c1', ?)", JSON.stringify(["João Silva", "Ana Costa"]));
  w.d.x("INSERT INTO gm_seller_profiles (client_id, seller_name, phone, title) VALUES ('c1', 'João Silva', '8135550101', 'Estimator')");
  return w;
}
const raw = (w, path) => w.W.default.fetch(new Request("https://apex-api.test" + path), w.env, { waitUntil() {} });
const path = (n) => "/api/clients/c1/gm/seller-profiles/" + encodeURIComponent(n) + "/card";

{
  const w = await world(false);
  const r = await w.req("POST", path("João Silva"), {}, await sessionFor(w, "João Silva"));
  check("before the migration the card says not available yet", r.status === 200 && r.json.available === false, r.text);
  check("before the migration the public route is 404", (await raw(w, "/api/public/seller-card/" + "a".repeat(48))).status === 404);
}

async function sessionFor(w, seller) {
  const user = "u" + seller.replace(/[^A-Za-z]/g, ""), token = "capt_" + sha("tok-" + user).slice(0, 40);
  w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, 'c1', 'x', 0, 'seller', ?)", user, seller);
  w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'c1', ?, ?)", sha(token), user, new Date(Date.now() + 3600000).toISOString());
  return { headers: { Authorization: "Bearer " + token } };
}
function sha(v) { return createHash("sha256").update(v).digest("hex"); }

{
  const w = await world(true);
  const me = await sessionFor(w, "João Silva");
  // The page opens My card with role.seller_name: a real salesperson's is their own.
  const role = await w.req("GET", "/api/role", undefined, me);
  check("a real seller's role carries their own salesperson name", role.status === 200 && role.json.seller_name === "João Silva", role.text);
  // In a staff preview it is the previewed salesperson, never the staff name.
  const line = /window\.PORTAL_SELLER_NAME = (isSellerSession \?[^;]+);/.exec(readFileSync("portal.html", "utf8"))[1];
  const pick = new Function("isSellerSession", "PREVIEW_AS", "PREVIEW_SELLER", "role", "return " + line);
  check("a staff preview uses the previewed salesperson", pick(true, "c1", "Ana Costa", { display_name: "Nicole" }) === "Ana Costa");
  check("a real seller keeps their own name", pick(true, null, null, role.json) === "João Silva" && pick(true, null, "Ana Costa", role.json) === "João Silva");
  const none = await w.req("GET", path("João Silva"), undefined, me);
  check("a seller sees no card until one is made", none.status === 200 && none.json.available === true && none.json.card_link === null, none.text);
  const made = await w.req("POST", path("João Silva"), {}, me);
  const token = (/\?s=([a-f0-9]{48})$/.exec((made.json && made.json.card_link) || "") || [])[1];
  check("a seller makes their own card", !!token && made.json.wallet_url === null && made.json.message.indexOf("Oi, aqui é João da Marlow Roofing") === 0, made.text);
  const again = await w.req("POST", path("João Silva"), {}, me);
  check("making it again keeps the same link", again.json.card_link === made.json.card_link);
  check("a seller cannot open another seller's card", (await w.req("POST", path("Ana Costa"), {}, me)).status === 403);
  const pub = await w.req("GET", "/api/public/seller-card/" + token);
  check("the public card has the seller and no referral link", pub.status === 200 && pub.json.card.display_name === "João Silva" && pub.json.card.title === "Estimator" && !/referral/.test(pub.text), pub.text);
  const vcf = await (await raw(w, "/api/public/seller-card/" + token + ".vcf")).text();
  check("the contact file holds the full name", vcf.indexOf("FN:João Silva (Marlow Roofing)") !== -1, vcf);
  check("without the secrets there is no pass", (await raw(w, "/api/public/seller-card/" + token + ".pkpass")).status === 404);

  Object.assign(w.env, { WALLET_PASS_CERT: pem("pass.pem"), WALLET_PASS_KEY: pem("pass.key"), WALLET_WWDR_CERT: pem("ca.pem") });
  const ready = await w.req("GET", path("João Silva"), undefined, me);
  check("with the secrets the wallet address is given", ready.json.wallet_url === "https://apex-api.test/api/public/seller-card/" + token + ".pkpass", ready.text);
  const res = await raw(w, "/api/public/seller-card/" + token + ".pkpass");
  check("the pass is served as a .pkpass", res.status === 200 && res.headers.get("Content-Type") === "application/vnd.apple.pkpass");
  writeFileSync(join(dir, "card.pkpass"), new Uint8Array(await res.arrayBuffer()));
  execFileSync("unzip", ["-o", "-q", "card.pkpass", "-d", "x"], { cwd: dir });
  let verified = true;
  try { sh(["cms", "-verify", "-inform", "DER", "-in", "x/signature", "-content", "x/manifest.json", "-binary", "-CAfile", "ca.pem", "-purpose", "any", "-out", "/dev/null"]); } catch (e) { verified = false; }
  check("openssl verifies the signature", verified);
  const pj = JSON.parse(readFileSync(join(dir, "x/pass.json"), "utf8"));
  check("the pass shows the seller and the business, the QR opens the web card, no Apex name",
    pj.generic.primaryFields[0].value === "João Silva" && pj.organizationName === "Marlow Roofing" && pj.logoText === "Marlow Roofing" &&
    pj.barcodes[0].message === made.json.card_link && !/Apex/.test(JSON.stringify([pj.generic, pj.organizationName, pj.description, pj.logoText])), JSON.stringify(pj));
  w.d.x("UPDATE gm_config SET vendedores_json = ? WHERE client_id = 'c1'", JSON.stringify(["Ana Costa"]));
  check("a salesperson taken off the list has no card any more", (await raw(w, "/api/public/seller-card/" + token)).status === 404);
}

// ---- turned off salesperson, turned off or archived business ----
{
  const w = await world(true);
  Object.assign(w.env, { WALLET_PASS_CERT: pem("pass.pem"), WALLET_PASS_KEY: pem("pass.key"), WALLET_WWDR_CERT: pem("ca.pem") });
  const me = await sessionFor(w, "João Silva");
  const made = await w.req("POST", path("João Silva"), {}, me);
  const token = /\?s=([a-f0-9]{48})$/.exec(made.json.card_link)[1];
  const codes = async () => {
    const out = [];
    for (const s of ["", ".vcf", "/photo", ".pkpass"]) { out.push((await raw(w, "/api/public/seller-card/" + token + s)).status); }
    return out.join(",");
  };
  await w.env.ASSETS.put("p.jpg", new Uint8Array([255, 216, 255]), { httpMetadata: { contentType: "image/jpeg" } });
  w.d.x("UPDATE gm_seller_profiles SET photo_r2_key = 'p.jpg' WHERE seller_name = 'João Silva'");
  const ON = "200,200,200,200", OFF = "404,404,404,404";
  const is = async (label, want) => { const got = await codes(); check(label, got === want, got); };
  await is("on: the card works", ON);
  w.d.x("INSERT INTO client_login_off (username, client_id, off_at, off_by) VALUES ('uJooSilva', 'c1', '2026-12-07', 'o')");
  w.d.x("INSERT INTO client_login_off (username, client_id, off_at, off_by) SELECT username, 'c1', '2026-12-07', 'o' FROM client_logins WHERE client_id = 'c1' AND username != 'uJooSilva'");
  await is("old login turned off: page, contact, photo and pass are 404", OFF);
  w.d.x("DELETE FROM client_login_off");
  await is("old login turned on again: the card works", ON);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, username, status) SELECT 'p1', 'c1', 'seller', 'João Silva', '+18135550101', username, 'disabled' FROM client_logins WHERE client_id = 'c1'");
  await is("disabled person: page, contact, photo and pass are 404", OFF);
  w.d.x("UPDATE login_people SET status = 'active' WHERE id = 'p1'");
  await is("person turned on again: the card works", ON);
  for (const source of ["staff", "billing", "ended"]) {
    w.d.x("INSERT INTO client_access_off (client_id, source, off_at, off_by) VALUES ('c1', ?, '2026-12-07', 'x')", source);
    await is("business off (" + source + "): 404", OFF);
    w.d.x("DELETE FROM client_access_off");
  }
  w.d.x("UPDATE clients SET archived = 1 WHERE id = 'c1'");
  await is("archived business: 404", OFF);
}

// ---- security pass: removal, limits, roles, no leaks, fail closed ----
{
  const w = await world(true);
  const me = await sessionFor(w, "João Silva");
  const make = async () => /\?s=([a-f0-9]{48})$/.exec((await w.req("POST", path("João Silva"), {}, me)).json.card_link)[1];
  const open = async (t) => (await raw(w, "/api/public/seller-card/" + t)).status;
  const token = await make();
  const hits = () => w.d.q("SELECT COUNT(*) AS n FROM gm_referral_hits")[0].n;
  const before = hits();
  check("an unknown token is 404 and counts nothing", (await open("b".repeat(48))) === 404 && Object.keys(w.counts).length === 0 && hits() === before);
  check("a card view writes nothing to D1 and counts in the object", (await open(token)) === 200 && hits() === before && Object.keys(w.counts).some((k) => k.startsWith("card_token:")));
  w.cap = { card_token: 1 };
  check("over the card limit is 429", (await open(token)) === 429);
  w.cap = {};

  const staff = async (role) => {
    const t = "capt_" + sha("tok-" + role).slice(0, 40);
    w.d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, 'c1', 'x', 0, ?, ?)", role, role, role);
    w.d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, 'c1', ?, ?)", sha(t), role, new Date(Date.now() + 3600000).toISOString());
    return (await w.req("POST", path("João Silva"), {}, { headers: { Authorization: "Bearer " + t } })).status;
  };
  check("the owner and a partner may open a card; other staff may not",
    (await staff("client")) === 200 && (await staff("partner")) === 200 && (await staff("staff")) === 403 && (await staff("staff_finance")) === 403);

  const realPrepare = w.env.DB.prepare.bind(w.env.DB);
  for (const table of ["client_access_off", "client_login_off", "login_people"]) {
    w.env.DB.prepare = (sql) => { if (new RegExp("FROM " + table).test(sql)) { throw new Error("D1_ERROR: secret detail " + table); } return realPrepare(sql); };
    const r = await w.req("GET", "/api/public/seller-card/" + token);
    check("a failed " + table + " read shows no card and no error detail", r.status === 500 && !/secret detail|D1_ERROR/.test(r.text), r.status + " " + r.text);
  }
  w.env.DB.prepare = realPrepare;

  const owner = { headers: { Authorization: "Bearer capt_" + sha("tok-client").slice(0, 40) } };
  const putList = (list) => w.req("PUT", "/api/clients/c1/gm/config", { vendedores: list }, owner);
  const p1 = await putList(["Ana Costa"]);
  await putList(["Ana Costa", "João Silva"]);
  check("taken off the list and added again: the old link stays dead", p1.status === 200 && (await open(token)) === 404, p1.text);

  const second = await make();
  const del = await w.req("DELETE", "/api/clients/c1/seller-logins/uJooSilva", undefined, { who: "dev" });
  check("removing an old salesperson login turns the card off", del.status === 200 && (await open(second)) === 404, del.status + " " + del.text);
  const refused = await w.req("POST", path("João Silva"), {}, owner);
  check("while off, no card is made or sent", refused.status === 409, refused.text);
  w.d.x("INSERT INTO login_people (id, client_id, role, display_name, phone_e164, status) VALUES ('p-re', 'c1', 'seller', 'João Silva', '+18135550111', 'invited')");
  const back = await w.req("POST", path("João Silva"), {}, owner);
  check("invited again: the same link works", (await open(second)) === 200 && back.json.card_link.endsWith("?s=" + second), back.text);
  w.d.x("UPDATE login_people SET status = 'disabled' WHERE id = 'p-re'");
  check("turned off again: 404", (await open(second)) === 404);
  await putList(["Ana Costa"]);
  check("off the list: the token is cleared for good", w.d.q("SELECT card_token FROM gm_seller_profiles WHERE seller_name = 'João Silva'")[0].card_token === null);
}
{
  // The self removal route needs a closure setup of its own, so the real
  // removal function is run alone against a database that records its SQL.
  const F = build(["deletionRemovePerson", "gmSellerCardRevoke", "clientAccessTableAbsent"]);
  const ran = [];
  const stmt = (sql) => { const st = { sql, args: [], bind: (...a) => { st.args = a; return st; }, run: async () => { ran.push(st); }, first: async () => ({ seller_name: "João Silva" }) }; return st; };
  await F.deletionRemovePerson({ DB: { prepare: stmt, batch: async (l) => { ran.push(...l); } } }, "c1", "ujoao", null, "seller");
  const cut = ran.find((s) => /SET card_token = NULL/.test(s.sql));
  check("a salesperson removing their own account kills the card", !!cut && cut.args[0] === "c1" && cut.args[1] === "João Silva");
}
