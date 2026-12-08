// Runs C and D, phase 23: the screens. The REAL account-access.js runs on a small
// stand in page with a fake api. Nothing is sent anywhere.
//
//   node scripts/test-business-deletion-pages.mjs
import { readFileSync } from "node:fs";
import { loadPage } from "./fixtures/mini-dom.mjs";

let fail = 0, pass = 0;
const ok = (c, m, x) => { console.log((c ? "PASS  " : "FAIL  ") + m + (c || !x ? "" : "  :: " + String(x).slice(0, 300))); if (c) { pass++; } else { fail++; } };
const shared = readFileSync(new URL("../account-access.js", import.meta.url), "utf8");
const NAMES = /Nicole|Rafa|Alice/;
function page(answers, native) {
  const sent = [];
  const p = loadPage([shared], { apexIsNative: () => !!native, TextEncoder: TextEncoder, Blob: Blob, URL: { createObjectURL: () => "blob:x" } });
  p.sent = sent;
  p.api = function (path, opts) {
    sent.push([path, opts && opts.body]);
    const key = Object.keys(answers).find((k) => path.indexOf(k) === 0);
    const a = key ? answers[key] : { status: 404, json: {} };
    const r = typeof a === "function" ? a(path, opts) : a;
    return Promise.resolve({ ok: (r.status || 200) < 300, status: r.status || 200, json: () => Promise.resolve(r.json), arrayBuffer: () => Promise.resolve(new TextEncoder().encode(r.text || "x").buffer) });
  };
  return p;
}
const closureDelete = (role, extra) => ({ status: 200, json: Object.assign({ show: true, armed: true, role: role, business_name: "Sunrise Builders", sub_source: "web", paid_end: "2026-12-20", delete_date: "2027-01-06",
  confirm: { fresh: false, has_password: true }, closure: { id: "cl-1", kind: "delete", all_date: "2027-01-06", stages: [{ stage: "all", date: "2027-01-06" }] } }, extra || {}) });

for (const lang of ["en", "pt"]) {
  const W = lang === "en"
    ? { banner: "This business will be deleted on 01/06/2027.", keep: "Keep my business", dl: "Download my records", del: "Delete this business on 01/06/2027", pw: "To confirm it is you, enter your password.",
        warn: "Warnings will be shown here and sent as notifications.", rec: "Received 12/07/2026. Deletion date 01/06/2027. You will get a notification when it is done.", useUntil: "You can use Apex until 12/20/2026.",
        me: "Delete my account", meDone: "Your request was received on 12/07/2026. Your sign in is closed.", webOnly: "To download your records, sign in at apex.resonateai.online in a web browser." }
    : { banner: "Esta empresa será excluída em 01/06/2027.", keep: "Manter minha empresa", dl: "Baixar meus registros", del: "Excluir esta empresa em 01/06/2027", pw: "Para confirmar que é você, digite a sua senha.",
        warn: "Os avisos serão mostrados aqui e enviados como notificações.", rec: "Recebido em 12/07/2026. Data da exclusão: 01/06/2027. Você receberá uma notificação quando estiver concluído.", useUntil: "Você pode usar o Apex até 12/20/2026.",
        me: "Excluir minha conta", meDone: "Recebemos o seu pedido em 12/07/2026. O seu acesso está fechado.", webOnly: "Para baixar os seus registros, entre em apex.resonateai.online pelo navegador." };
  {
    const p = page({ "/api/me/closure/shown": { json: { ok: true } }, "/api/me/closure": closureDelete("owner"), "/api/me/delete-business": { json: { ok: true, received_date: "2026-12-07", deletion_date: "2027-01-06" } } });
    await p.win.apexClosureStart({ lang: lang, api: p.api }); await p.settle();
    ok(p.text().indexOf(W.banner) !== -1 && p.visibleButton(W.keep) && p.visibleButton(W.dl), lang + ": the owner sees the delete banner with Keep my business and Download my records", p.text());
    ok(p.sent.some((s) => s[0] === "/api/me/closure/shown" && s[1].closure_id === "cl-1" && s[1].stage === "all" && s[1].erase_date === "2027-01-06"), lang + ": drawing it reports the proof once per stage");
    ok(p.win.apexDeleteFlow({ lang: lang, api: p.api }) === true, lang + ": armed: the new owner screen opens");
    const tx = p.text();
    ok(tx.indexOf(W.pw) !== -1 && tx.indexOf(W.warn) !== -1 && tx.indexOf(W.useUntil) !== -1 && p.visibleButton(W.del) && !NAMES.test(tx), lang + ": step 2 has the exact words, the date on the button, no staff name", tx);
    p.click(W.del); await p.settle();
    ok(p.sent.some((s) => s[0] === "/api/me/delete-business") && p.text().indexOf(W.rec) !== -1, lang + ": after the request, the received and deletion dates", p.text());
  }
  {
    const p = page({ "/api/me/closure": closureDelete("partner") });
    await p.win.apexClosureStart({ lang: lang, api: p.api }); await p.settle();
    ok(p.text().indexOf(W.banner) !== -1 && !p.visibleButton(W.keep) && !p.sent.some((s) => s[0] === "/api/me/closure/shown"), lang + ": a partner sees the banner, never the buttons, and proves nothing");
  }
  {
    const p = page({ "/api/me/closure": { json: { show: false, armed: true, role: "other", confirm: { fresh: true } } }, "/api/me/delete": { json: { ok: true, received_date: "2026-12-07", closed: true } } });
    await p.win.apexClosureStart({ lang: lang, api: p.api }); await p.settle();
    let out = 0;
    ok(p.win.apexDeleteFlow({ lang: lang, api: p.api, onSignOut: () => { out++; } }) === true, lang + ": a non owner gets their own delete screen when armed");
    p.click(W.me); await p.settle();
    ok(p.text().indexOf(W.meDone) !== -1, lang + ": the screen itself confirms the sign in is closed", p.text());
  }
  {
    const p = page({ "/api/me/closure": { json: { show: false, armed: false } } });
    await p.win.apexClosureStart({ lang: lang, api: p.api }); await p.settle();
    ok(p.win.apexDeleteFlow({ lang: lang, api: p.api }) === false, lang + ": not armed: the caller keeps the run B dialog");
  }
  {
    const p = page({}, true);
    p.win.apexDownloadRecords({ lang: lang, api: p.api, native: true });
    ok(p.text().indexOf(W.webOnly) !== -1 && p.sent.length === 0, lang + ": in the iPhone app the download says to use a web browser");
  }
}
{
  const p = page({ "/api/me/export/manifest": { json: { tables: [{ name: "gm_leads", rows: 1, pages: 1 }], files: [{ entry: "f" + "1".repeat(24), name: "a.jpg" }], no_pdf: [] } },
    "/api/me/export/table": { text: "id\r\n1\r\n" }, "/api/me/export/file": { text: "jpg" } });
  let blobs = 0;
  p.win.URL = { createObjectURL: () => { blobs++; return "blob:x"; } };
  p.win.apexDownloadRecords({ lang: "en", api: p.api });
  await p.settle();
  ok(p.text().indexOf("Download ready.") !== -1 && p.sent.some((s) => s[0].indexOf("/api/me/export/file?entry=f") === 0) && !p.sent.some((s) => /key=/.test(s[0])), "the download asks by entry id, never by file key, and finishes", p.text());
}
{
  const p = page({ "/api/billing/status": { json: { has_billing: true, source: "stripe", can_manage: true, status: "active" } }, "/api/billing/cancel-in-app": { json: { ok: true, cancel_at: "2026-12-20T05:00:00Z" } } }, true);
  const box = p.doc.createElement("div"); p.doc.body.appendChild(box);
  await p.win.apexNativeCancelCard(box, { lang: "en", native: true, api: p.api });
  ok(p.visibleButton("Cancel subscription") && !p.buttons().some((b) => /Manage billing/.test(b.textContent)), "iPhone app: a card subscriber sees Cancel subscription and no web billing link");
  p.click("Cancel subscription"); p.click("Cancel my subscription"); await p.settle();
  ok(p.sent.some((s) => s[0] === "/api/billing/cancel-in-app") && p.opened.length === 0 && p.navigated.length === 0 && p.text().indexOf("Your subscription ends on 12/20/2026.") !== -1, "the cancel is done inside the app, nothing opens outside", p.text());
}
{
  const p = page({ "/api/me/export/manifest?files_cursor=": { json: { files: [{ entry: "f" + "2".repeat(24), name: "b.jpg" }], files_page: "c1", files_next: null } },
    "/api/me/export/manifest": { json: { tables: [], tables_complete: true, files: [{ entry: "f" + "1".repeat(24), name: "a.jpg" }], files_page: "", files_next: "c1", no_pdf: [] } },
    "/api/me/export/file": { text: "jpg" } });
  p.win.apexDownloadRecords({ lang: "en", api: p.api });
  await p.settle();
  ok(p.sent.some((s) => s[0] === "/api/me/export/manifest?files_cursor=c1") && p.sent.some((s) => s[0] === "/api/me/export/file?entry=f" + "2".repeat(24) + "&page=c1") && p.text().indexOf("Download ready.") !== -1,
    "every page of files is fetched, each file by its page and entry", p.sent.map((x) => x[0]).join(" "));
}
{
  const p = page({ "/api/me/export/manifest": { json: { tables: [], tables_complete: false, tables_failed: ["gm_leads"], files: [], files_page: "", files_next: null, no_pdf: [] } } });
  p.win.apexDownloadRecords({ lang: "en", api: p.api });
  await p.settle();
  ok(p.text().indexOf("Download ready.") === -1 && p.text().indexOf("These files could not be included:") !== -1 && p.text().indexOf("gm_leads") !== -1, "an incomplete manifest is never called ready and names what is missing", p.text());
}
{
  const p = page({ "/api/me/export/manifest?files_cursor=": { status: 500, json: {} },
    "/api/me/export/manifest": { json: { tables: [], tables_complete: true, files: [], files_page: "", files_next: "c1", no_pdf: [] } } });
  p.win.apexDownloadRecords({ lang: "en", api: p.api });
  await p.settle();
  ok(p.text().indexOf("Download ready.") === -1 && p.text().indexOf("Could not prepare the download. Try again.") !== -1, "a failed page of files is never called ready", p.text());
}
console.log((fail ? "FAIL" : "PASS") + "  " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
