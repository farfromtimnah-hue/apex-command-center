// Account deletion requests recorded in the app (run B, phase 6). The whole
// REAL Worker answers through its real router on an in-memory SQLite with the
// live schema, and the REAL page script runs on a small stand in page.
// Nothing is sent: every outside request is refused.
//
//   node scripts/test-deletion-request.mjs
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { newWorld } from "./fixtures/flow-world.mjs";
import { fakeGoogle } from "./fixtures/fake-google.mjs";

let fail = 0, pass = 0;
const ok = (c, m) => { console.log((c ? "PASS  " : "FAIL  ") + m); if (c) { pass++; } else { fail++; } };
const sha = (s) => createHash("sha256").update(s).digest("hex");
const google = await fakeGoogle("test");
const root = new URL("../", import.meta.url);

function world() {
  const w = newWorld();
  const d = w.d, CID = w.CID;
  d.x("UPDATE clients SET plan = 'business_system' WHERE id = ?", CID);
  d.x("INSERT INTO clients (id, name, plan) VALUES ('client-2', 'Other Business', 'business_system')");
  d.x("INSERT INTO clients (id, name, plan) VALUES ('client-3', 'Consulting Co', 'consulting')");
  [["partner1", CID, "partner", "Paula Partner"], ["staff1", CID, "staff", "Stan Staff"], ["money1", CID, "staff_finance", "Mona Money"],
    ["owner2", "client-2", "client", null], ["owner3", "client-3", "client", null], ["sel3", "client-3", "seller", "Cal Seller"]].forEach(function (l) {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], l[1], l[2], l[3]);
    const t = "capt_" + sha("tok-" + l[0]).slice(0, 40);
    w.tokens[l[0]] = t;
    d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(t), l[1], l[0], new Date(Date.now() + 3600000).toISOString());
  });
  // A developer with a registered browser, so the automatic ticket alert leaves a trace.
  d.x("INSERT INTO users (email, role) VALUES ('dev@apex.test', 'developer')");
  d.x("INSERT INTO push_subscriptions (id, user_email, endpoint, p256dh, auth) VALUES ('ps1', 'dev@apex.test', 'https://push.test/1', 'k', 'a')");
  w.rows = () => d.q("SELECT * FROM support_tickets WHERE kind = 'deletion'");
  w.alerted = () => { const r = d.one("SELECT last_error, last_sent_at FROM push_subscriptions WHERE id = 'ps1'"); return !!(r.last_error || r.last_sent_at); };
  w.quiet = () => d.x("UPDATE push_subscriptions SET last_error = NULL, last_sent_at = NULL");
  w.ask = (scope, who, extra) => w.call("POST", "/api/me/deletion-request", Object.assign({ scope: scope }, extra || {}), who);
  return w;
}
const easternToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const plus30 = (ymd) => new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10) + 30)).toISOString().slice(0, 10);

console.log("--- the route ---");
{
  const w = world();
  const none = await w.ask("business", null);
  ok(none.status === 401 && w.rows().length === 0, "not signed in: 401 and nothing stored (" + none.status + ")");

  const first = await w.ask("business", "owner1");
  const rows = w.rows();
  ok(first.status === 200 && rows.length === 1, "owner asks to delete the business: one row (" + first.status + ", " + rows.length + " rows)");
  const row = rows[0] || {};
  const today = easternToday();
  ok(row.status === "open" && row.kind === "deletion", "the row is an open ticket of kind deletion");
  const s = String(row.summary_en || "");
  ok([w.CID, "owner1", "client", "business", today, plus30(today)].every((x) => s.indexOf(x) !== -1), "the summary names business, login, role, scope, request date and the date 30 days later: " + s);
  ok(s.indexOf("Sunrise") === -1 && s.indexOf("8135550100") === -1 && s.indexOf("office@") === -1 && !row.reporter_email, "nothing else about the person is stored");
  ok(first.json && first.json.received_date === today && first.json.deletion_date === plus30(today), "the answer carries both dates");
  ok(w.alerted(), "the automatic ticket alert was raised");

  w.quiet();
  const second = await w.ask("business", "owner1");
  ok(second.status === 200 && w.rows().length === 1, "a second press adds no row (" + second.status + ", " + w.rows().length + " rows)");
  ok(second.json && second.json.received_date === first.json?.received_date && second.json.deletion_date === first.json?.deletion_date, "the second press returns the first request's dates");
  ok(!w.alerted(), "the second press raises no second alert");
}
{
  const w = world();
  const sel = await w.ask("business", "seller-sam");
  ok(sel.status === 403 && w.rows().length === 0, "a seller asking for the business: 403, nothing stored (" + sel.status + ")");
  for (const who of ["partner1", "staff1", "money1"]) {
    const r = await w.ask("business", who);
    ok(r.status === 403, who + " asking for the business: 403 (" + r.status + ")");
  }
  for (const who of ["seller-sam", "partner1", "staff1", "money1"]) {
    const r = await w.ask("me", who);
    ok(r.status === 200, who + " asking to delete their own sign in: 200 (" + r.status + " " + (r.json && r.json.error) + ")");
  }
  ok(w.rows().length === 4, "one row each (" + w.rows().length + ")");
  const own = await w.ask("me", "owner1");
  ok(own.status === 403 && /empresa/.test(String(own.json && own.json.error_pt)) && /business/.test(String(own.json && own.json.error_en)),
    "the owner asking for 'me' is refused and told to delete the business: " + (own.json && own.json.error));
  ok(w.rows().length === 4, "and nothing was stored");
}
{
  const w = world();
  const r = await w.ask("business", "owner1", { client_id: "client-2", username: "owner2", role: "developer" });
  ok(r.status === 400 && w.rows().length === 0, "a body naming another business is refused and changes nothing (" + r.status + ")");
  const q = await w.call("POST", "/api/me/deletion-request?client_id=client-2", { scope: "business" }, "owner1");
  ok(q.status === 200 && w.rows().length === 1 && w.rows()[0].summary_en.indexOf("client-2") === -1, "a query string naming another business is ignored");
}
{
  const w = world();
  for (const bad of [{}, { scope: "everything" }, { scope: 1 }, { scope: ["me"] }]) {
    const r = await w.call("POST", "/api/me/deletion-request", bad, "partner1");
    ok(r.status === 400, "bad body " + JSON.stringify(bad) + ": 400 (" + r.status + ")");
  }
  const sixth = await w.ask("me", "partner1");
  const seventh = await w.ask("me", "partner1");
  ok(sixth.status === 200 && seventh.status === 429, "at most 5 requests per login per hour, then 429 (" + sixth.status + ", " + seventh.status + ")");
  const other = await w.ask("me", "staff1");
  ok(other.status === 200, "another login is not limited by it (" + other.status + ")");
}
{
  const w = world();
  const a = await w.ask("business", "owner3");
  const b = await w.ask("me", "sel3");
  ok(a.status === 403 && b.status === 403 && w.rows().length === 0 && !w.alerted(), "a consulting business: 403, nothing stored, no alert (" + a.status + ", " + b.status + ")");
  ok(a.json && a.json.consulting === true, "the answer says it is the consulting side");
  const me1 = await w.call("GET", "/api/portal/me", undefined, "owner1");
  const me3 = await w.call("GET", "/api/portal/me", undefined, "owner3");
  ok(me1.json && me1.json.plan === "business_system", "GET /api/portal/me says business_system (" + (me1.json && me1.json.plan) + ")");
  ok(me3.json && me3.json.plan === "consulting", "GET /api/portal/me says consulting (" + (me3.json && me3.json.plan) + ")");
}
{
  const w = world();
  w.d.x("INSERT INTO users (email, role, client_id) VALUES ('boss@gmail.test', 'client', ?)", w.CID);
  w.tokens.google = await google.token("boss@gmail.test");
  w.tokens.dev = await google.token("dev@apex.test");
  const g = await w.ask("business", "google");
  ok(g.status === 200 && w.rows()[0] && w.rows()[0].summary_en.indexOf("boss@gmail.test") !== -1, "the owner signed in with Google: recorded under the email (" + g.status + ")");
  const dev = await w.ask("business", "dev");
  ok(dev.status === 403 && w.rows().length === 1, "an Apex staff login: 403 (" + dev.status + ")");
  w.d.x("UPDATE client_logins SET must_change_password = 1 WHERE username = 'partner1'");
  const forced = await w.ask("me", "partner1");
  ok(forced.status === 200, "a person on the forced new password screen can still ask (" + forced.status + ")");
}

console.log("--- the page ---");
const pageFile = new URL("account-access.js", root);
if (!existsSync(pageFile)) {
  ok(false, "account-access.js exists");
} else {
  const { loadPage } = await import("./fixtures/mini-dom.mjs");
  const src = readFileSync(pageFile, "utf8");
  // The file also holds the account turned off screens, which do open WhatsApp,
  // so the check reads exactly the in app deletion dialog.
  const dialog = src.slice(src.indexOf("function deletionOpen("), src.indexOf("window.apexDeletionOpen = deletionOpen;"));
  ok(dialog.length > 500 && dialog.indexOf("window.open") === -1 && dialog.indexOf("wa.me") === -1, "the deletion dialog code has no window.open");
  for (const lang of ["en", "pt"]) {
    for (const isOwner of [true, false]) {
      const p = loadPage([src]);
      const sent = [];
      p.win.apexDeletionOpen({ lang: lang, isOwner: isOwner, send: function (scope) { sent.push(scope); return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ received_date: "2026-12-05", deletion_date: "2027-01-04" }) }); } });
      const before = p.text();
      const own = lang === "en" ? "This removes your sign in, your passkeys, your devices and your phone number from Apex. Records you made for the business, such as estimates and notes, belong to the business and stay with it."
        : "Isto remove o seu acesso, as suas passkeys, os seus aparelhos e o seu número de telefone do Apex. Os registros que você fez para a empresa, como orçamentos e anotações, pertencem à empresa e continuam com ela.";
      const owners = lang === "en" ? "Your account and your company's data will be deleted within 30 days. We confirm in writing once it is done."
        : "Sua conta e os dados da sua empresa serão excluídos em até 30 dias. Confirmamos por escrito quando estiver concluído.";
      ok(isOwner ? (before.indexOf(owners) !== -1 && before.indexOf(own) === -1) : (before.indexOf(own) !== -1 && before.indexOf(owners) === -1),
        lang + (isOwner ? " owner" : " other login") + ": the right first paragraph");
      p.click(lang === "en" ? "Send deletion request" : "Enviar pedido de exclusão");
      await p.settle();
      const after = p.text();
      const done = lang === "en" ? "Received 12/05/2026. Deletion date 01/04/2027. We will confirm in writing when it is done."
        : "Recebido em 12/05/2026. Data da exclusão: 01/04/2027. Vamos confirmar por escrito quando estiver concluído.";
      ok(sent.join() === (isOwner ? "business" : "me") && after.indexOf(done) !== -1, lang + (isOwner ? " owner" : " other login") + ": saved, then the two dates are shown");
      ok(!p.visibleButton(lang === "en" ? "Send deletion request" : "Enviar pedido de exclusão") && p.opened.length === 0, "no second send button and no window opened");
    }
    const p = loadPage([src]);
    p.win.apexDeletionOpen({ lang: lang, isOwner: true, send: function () { return Promise.reject(new Error("offline")); } });
    p.click(lang === "en" ? "Send deletion request" : "Enviar pedido de exclusão");
    await p.settle();
    const failed = lang === "en" ? "We could not send your request. Try again." : "Não foi possível enviar o seu pedido. Tente de novo.";
    ok(p.text().indexOf(failed) !== -1 && p.visibleButton(lang === "en" ? "Send deletion request" : "Enviar pedido de exclusão") && p.opened.length === 0,
      lang + ": a failure says so, keeps the button and opens no window");
  }
  // Found in a browser: a button style that sets display beats the hidden
  // attribute, so the style sheet has to say hidden wins.
  ok(src.indexOf(".apx-btn[hidden]{display:none;}") !== -1, "a hidden button is really hidden on screen");
  // A consulting answer hands over to the existing flow and shows no failure.
  const p = loadPage([src]);
  let handed = 0;
  p.win.apexDeletionOpen({ lang: "en", isOwner: true, onConsulting: function () { handed++; }, send: function () { return Promise.resolve({ ok: false, status: 403, json: () => Promise.resolve({ consulting: true }) }); } });
  p.click("Send deletion request");
  await p.settle();
  ok(handed === 1 && p.text().indexOf("We could not send") === -1, "a consulting answer opens the existing consulting dialog instead");
}
{
  const portal = readFileSync(new URL("portal.html", root), "utf8");
  const m = /function startDeleteAccount\(\) \{[\s\S]*?\n    \}/.exec(portal);
  ok(!!m, "portal.html has one entry point for Delete my account");
  if (m) {
    const run = (plan, role) => {
      const calls = { old: 0, neu: null };
      new Function("portalPlan", "portalLoginRole", "openDeleteAccount", "apexDeletionOpen", "isEn", "apiFetch", m[0] + "\nstartDeleteAccount();")(
        plan, role, () => { calls.old++; }, (o) => { calls.neu = o; }, () => true, () => Promise.resolve());
      return calls;
    };
    ok(run("consulting", "client").old === 1 && run("consulting", "client").neu === null, "consulting opens the existing dialog");
    ok(run("business_system", "client").old === 0 && run("business_system", "client").neu.isOwner === true, "Business System owner gets the in app dialog as owner");
    ok(run("business_system", "partner").neu.isOwner === false && run("business_system", "seller").neu.isOwner === false, "partner and seller get it as not owner");
    ok(run(null, "client").old === 0 && !!run(null, "client").neu, "side unknown: the new in app dialog");
  }
  ok(/onclick="startDeleteAccount\(\)"/.test(portal), "the footer link uses it");
  const oldFlow = /function submitDeleteAccount\(\) \{[\s\S]*?\n    \}/.exec(portal);
  ok(!!oldFlow && oldFlow[0].indexOf("SUPPORT_ROUTES.technical.phone") !== -1 && oldFlow[0].indexOf("window.open") !== -1, "the consulting WhatsApp flow is unchanged");
}

console.log("\n" + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
