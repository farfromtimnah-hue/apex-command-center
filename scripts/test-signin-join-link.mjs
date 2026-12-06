// Offline check: sign in page join link, and the "website" lead source.
//
//   node scripts/test-signin-join-link.mjs
//
// Runs the real handler against a recording fake database. No network.
import { readFileSync } from "fs";

const worker  = readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const clients = readFileSync(new URL("../clients.html", import.meta.url), "utf8");
const page    = readFileSync(new URL("../apex-referral.html", import.meta.url), "utf8");
const migration = readFileSync(new URL("../migrations/apex_partners.sql", import.meta.url), "utf8");

function slice(src, a, b) {
  const i = src.indexOf(a), j = src.indexOf(b, i);
  if (i < 0 || j < 0) { throw new Error("marker not found: " + a); }
  return src.slice(i, j);
}

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label +
    (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};

// ── Fake D1 ───────────────────────────────────────────────────────────────
let statements = [];
let rows = {};        // { first: <row>, all: [<rows>] }
const makeEnv = (cfg = {}) => {
  statements = [];
  rows = cfg;
  return {
    DB: {
      prepare(sql) {
        statements.push(sql);
        const stmt = {
          bind: (...b) => { statements[statements.length - 1] = { sql, binds: b }; return stmt; },
          first: async () => (typeof rows.first === "function" ? rows.first(sql) : rows.first ?? null),
          all:   async () => ({ results: rows.all || [] }),
          run:   async () => ({ success: true })
        };
        return stmt;
      }
    }
  };
};
const sqlText = (s) => (typeof s === "string" ? s : s.sql);
const allSql = () => statements.map(sqlText).join("\n");

// ── Load the real Worker logic ────────────────────────────────────────────
globalThis.jsonOk  = (o) => ({ ok: true, body: o });
globalThis.jsonErr = (m, code) => ({ ok: false, error: m, status: code });

eval(slice(worker, "function isAdminRole(user)", "// ---------------------------------------------------------------------------\n// LEAD PIPELINE") +
  "\n; globalThis.isAdminRole = isAdminRole;");
eval(slice(worker, "function gmStr(v, max)", "function gmFinanceTipo(") +
  "\n; Object.assign(globalThis, { gmStr, gmNum });");
eval(slice(worker, "async function gmRunUpdate(", "// ---------------------------------------------------------------------------\n// Route: GET /api/clients/:id/gm/config") +
  "\n; globalThis.gmRunUpdate = gmRunUpdate;");
eval(slice(worker, "function gmReferralSlugValid(slug)", "async function gmPartnerBySlug(") +
  "\n; globalThis.gmReferralSlugValid = gmReferralSlugValid;");
eval(slice(worker, "function gmReferralSlug()", "async function handleGetGmPartners(") +
  "\n; globalThis.gmReferralSlug = gmReferralSlug;");
eval(slice(worker, "async function sellerCostsStartHidden(", "// ---------------------------------------------------------------------------\n// Auth middleware") + "\n; globalThis.sellerCostsStartHidden = sellerCostsStartHidden;");
eval(slice(worker, "var APEX_PARTNER_STATUSES = [", "async function handlePostReferralLead(") +
  "\n; Object.assign(globalThis, { APEX_PARTNER_STATUSES, apexPartnerFields," +
  " handleGetApexPartners, handlePostApexPartner, handlePutApexPartner, handleDeleteApexPartner," +
  " apexPartnerBySlug, handleGetApexReferralInfo, handlePostApexReferralLead });");

const req = (body) => ({
  url: "https://apex-api.example/api",
  headers: { get: () => "203.0.113.7" },
  json: async () => body
});


// Stubs for helpers outside the evaled slice.
globalThis.leadStagesFor = () => ["Lead", "Lista de espera"];
globalThis.bsStageStampSql = () => "";
globalThis.clientSetSwitchOff = async () => {};

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

// ── Part 1: the link on the sign in page ──
const EN = "https://apex.resonateai.online/join/?src=signin";
const PT = "https://apex.resonateai.online/join/pt/?src=signin&amp;lang=pt";
t("English target present", html.includes('href="' + EN + '"'), true);
t("Portuguese target present", html.includes('href="' + PT + '"'), true);
t("English words present", html.includes("New to Apex? Join the waitlist"), true);
t("Portuguese words present", html.includes("Novo no Apex? Entre na lista de espera"), true);
const joinAnchors = html.match(/<a [^>]*apex\.resonateai\.online\/join[^>]*>/g) || [];
t("two join links", joinAnchors.length, 2);
t("both open a new tab with noopener",
  joinAnchors.every((a) => /target="_blank"/.test(a) && /rel="noopener"/.test(a)), true);
t("the link uses the shared native opener", /apexOpenExternal\(a\.href\)/.test(html), true);
t("the link sits before the footer", html.indexOf("join-line") < html.indexOf("<footer>"), true);
t("English span wraps the English link",
  /<span class="show-en"><a href="https:\/\/apex\.resonateai\.online\/join\/\?src=signin"/.test(html), true);

// ── Part 2: the website source ──
t("website is an allowed source type",
  /var CLIENT_SOURCE_TYPES = \[[^\]]*"website"/.test(worker), true);

const OK = (sql) => /FROM apex_partners/.test(sql);
async function submit(plan, extra) {
  const env = makeEnv({ first: (sql) => OK(sql) ? { id: "p1", name: "Maria", plan } : { c: 0 } });
  const r = await handlePostApexReferralLead("abcdefghij", req({ nome: "Pessoa", elapsed_ms: 30000, ...extra }), env);
  const ins = statements.find((s) => /^INSERT INTO clients/.test(sqlText(s)));
  return { r, ins };
}
const cols = (ins) => ins.sql.match(/\(([^)]*)\) VALUES/)[1].split(",").map((x) => x.trim());
const raw = (ins, c) => ins.binds[cols(ins).filter((x) => !["status","stage_changed_at","language","lead_temperature"].includes(x)).indexOf(c)];

// The SQL stores COALESCE(?, 'partner'): a null bind means 'partner'.
t("insert defaults source_type to partner in SQL", /COALESCE\(\?, 'partner'\)/.test(
  (await submit("business_system", {})).ins.sql), true);
const val = (ins, c) => { const v = raw(ins, c); return c === "source_type" ? (v ?? "partner") : v; };
{
  const { r, ins } = await submit("business_system", { origem: "website", origem_detalhe: "  Join page  " });
  t("BS link, origem website: ok", r.ok, true);
  t("source_type is website", val(ins, "source_type"), "website");
  t("detail is cleaned", val(ins, "source_detail"), "Join page");
  t("partner credit kept", val(ins, "referred_by_partner_id"), "p1");
}
{
  const { ins } = await submit("business_system", { origem: "website", origem_detalhe: "x".repeat(300) });
  t("detail cut to 100 characters", val(ins, "source_detail").length, 100);
}
{
  const { ins } = await submit("business_system", {});
  t("no origem gives partner", val(ins, "source_type"), "partner");
  t("no origem gives no detail", val(ins, "source_detail"), null);
}
{
  const { ins } = await submit("business_system", { origem: "Website", origem_detalhe: "z" });
  t("wrong case is not website", val(ins, "source_type"), "partner");
}
{
  const { ins } = await submit("business_system", { origem: "instagram", origem_detalhe: "z" });
  t("unknown origem gives partner", val(ins, "source_type"), "partner");
  t("unknown origem stores no detail", val(ins, "source_detail"), null);
}
{
  const { ins } = await submit("consulting", { origem: "website", origem_detalhe: "z" });
  t("Consulting link ignores origem", val(ins, "source_type"), "partner");
  t("Consulting link stores no detail", val(ins, "source_detail"), null);
}

console.log(fails ? "\n" + fails + " FAILED" : "\nall passed");
process.exit(fails ? 1 : 0);
