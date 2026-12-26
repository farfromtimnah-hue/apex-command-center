// Lead card redesign, phase 1: data/lead-stage-needs-v1.json, the "Next step" content for every stage.
//
//   node scripts/test-lead-stage-needs.mjs
//
// One data file, English and Portuguese, a generic set for every trade, and an optional per trade override map
// keyed by clients.industry exactly as stored (empty today). The Worker imports it and returns it inside the
// existing GET gm/config payload, already resolved for the business's own trade. A trade override wins.
import { readFileSync } from "node:fs";
import { makeDb, loadWorker, makeStubs, mkReq, USERS, workerSrc } from "./fixtures/lead-reason-harness.mjs";

let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  console.log((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + " got " + JSON.stringify(actual)));
};
let data = null;
try { data = JSON.parse(readFileSync(new URL("../data/lead-stage-needs-v1.json", import.meta.url), "utf8")); } catch (e) { console.log("        could not read the file: " + e.message); }
const STAGES = ["novo_lead", "contato_feito", "visita_agendada", "estimate_enviado", "follow_up", "negociacao", "fechado", "perdido"];
const TICKS = ["first_contact_logged", "phone", "address", "service", "contact_card_sent", "needs_budget_noted", "decision_maker", "visit_booked", "address_and_gate", "photos",
  "visit_date", "estimate_viewed", "follow_up_date", "finance_status", "objection_logged", "contract_sent", "contract_signed", "deposit_received", "review_asked", "margin_on_target",
  "win_back_date", "reason_recorded"];
const stages = data && data.generic ? data.generic : {};

t("the file has a version, a generic set and an empty override map", [data && data.version, !!data && typeof data.generic === "object", data && JSON.stringify(data.overrides)], [1, true, "{}"]);
t("the generic set has the eight fixed stages and nothing else", Object.keys(stages).sort(), STAGES.slice().sort());
const both = (o) => !!o && typeof o.en === "string" && o.en.trim() !== "" && typeof o.pt === "string" && o.pt.trim() !== "";
t("every stage has a title, a sentence and a button in English and Portuguese", STAGES.filter((k) => !(stages[k] && stages[k].hero && both(stages[k].hero.title) && both(stages[k].hero.sentence) && both(stages[k].hero.button))), []);
t("every stage's main button names an action", STAGES.filter((k) => !(stages[k] && stages[k].hero && ["call", "booking", "estimate", "quick_texts", "contract", "review"].includes(stages[k].hero.action))), []);
t("every checklist item has a key, a tick rule and both languages", STAGES.flatMap((k) => ((stages[k] && stages[k].items) || []).filter((i) => !(i.key && TICKS.includes(i.tick) && both(i.label))).map((i) => k + ":" + i.key)), []);
t("every stage has a checklist, except none is required to be long", STAGES.filter((k) => !(stages[k] && Array.isArray(stages[k].items) && stages[k].items.length >= 2)), []);
t("item keys are unique inside a stage", STAGES.filter((k) => { const ks = ((stages[k] && stages[k].items) || []).map((i) => i.key); return new Set(ks).size !== ks.length; }), []);
t("the New Lead card carries the contact card reminder in both languages", both(stages.novo_lead && stages.novo_lead.note), true);
t("the deposit item cannot be tapped (no column holds it)", ((stages.fechado && stages.fechado.items) || []).filter((i) => i.tick === "deposit_received").map((i) => i.tappable), [false]);
t("the decision maker item is for couples only", STAGES.flatMap((k) => ((stages[k] && stages[k].items) || []).filter((i) => i.tick === "decision_maker").map((i) => i.only_when)), ["couple", "couple", "couple"]);
t("the Thumbtack review button is named", both(stages.fechado && stages.fechado.hero && stages.fechado.hero.thumbtack_button), true);

// tokens
const used = new Set();
const walk = (o) => { if (typeof o === "string") { (o.match(/\{[a-zA-Z]+\}/g) || []).forEach((x) => used.add(x)); } else if (o && typeof o === "object") { Object.values(o).forEach(walk); } };
walk(stages);
const allowed = new Set((data && data.tokens) || []);
t("every {token} used in the text is listed in tokens", [...used].filter((x) => !allowed.has(x)), []);
t("every listed variant condition is declared in conditions", STAGES.flatMap((k) => ((stages[k] && stages[k].hero && stages[k].hero.variants) || []).map((v) => v.when)).filter((w) => !((data && data.conditions) || []).includes(w)), []);

// wording rules
const strings = []; const collect = (o) => { if (typeof o === "string") { strings.push(o); } else if (o && typeof o === "object") { Object.values(o).forEach(collect); } };
collect(stages);
t("no long dash or en dash in any text", strings.filter((x) => /[–—]/.test(x)), []);
const ptAll = []; const collectPt = (o) => { if (o && typeof o === "object") { if (typeof o.pt === "string") { ptAll.push(o.pt); } Object.values(o).forEach(collectPt); } };
collectPt(stages);
t("Portuguese text has accented letters where the words need them", ptAll.filter((x) => /\b(voce|nao|orcamento|ligacao|numero|endereco|avaliacao|tambem|decisao)\b/i.test(x)), []);
t("at least some Portuguese text carries accents", ptAll.some((x) => /[áàâãéêíóôõúç]/i.test(x)), true);
t("no placeholder or sample names in the text", strings.filter((x) => /lorem|john doe|acme|example\.com/i.test(x)), []);

// the resolver: a trade override wins
const W = loadWorker(makeStubs({ user: USERS.owner }));
const R = (d, industry) => (typeof W.gmStageNeedsResolve === "function" ? W.gmStageNeedsResolve(d, industry) : "no function");
const fake = JSON.parse(JSON.stringify(data || { generic: {}, overrides: {} }));
fake.overrides = { Roofing: { novo_lead: { items: [{ key: "roof_photo", tick: "photos", label: { en: "Roof photos", pt: "Fotos do telhado" } }], hero: { title: { en: "Roofer call", pt: "Ligação do telhado" } } } } };
const generic = R(fake, null);
t("resolve: no industry gives the generic set", [generic && generic.stages && generic.stages.novo_lead && generic.stages.novo_lead.hero.title.en, Object.keys((generic && generic.stages) || {}).length], [stages.novo_lead && stages.novo_lead.hero.title.en, 8]);
t("resolve: an industry with no override gives the generic set", JSON.stringify(R(fake, "Pools")), JSON.stringify(generic));
const roof = R(fake, "Roofing");
t("resolve: the trade override wins for its stage (items and hero title)", [roof.stages.novo_lead.items.map((i) => i.key), roof.stages.novo_lead.hero.title.en], [["roof_photo"], "Roofer call"]);
t("resolve: the rest of that stage's hero stays generic", [roof.stages.novo_lead.hero.button.en, roof.stages.novo_lead.hero.action], [stages.novo_lead.hero.button.en, stages.novo_lead.hero.action]);
t("resolve: other stages stay generic for that trade", JSON.stringify(roof.stages.contato_feito), JSON.stringify(generic.stages.contato_feito));
t("resolve: the industry must match exactly as stored (case counts)", JSON.stringify(R(fake, "roofing")), JSON.stringify(generic));
t("resolve: an override for a stage the file does not know is ignored", Object.keys(R({ generic: fake.generic, overrides: { Roofing: { moon: { items: [] } } } }, "Roofing").stages).length, 8);
t("resolve: the answer carries the tokens, the conditions and the version", [roof.version, roof.tokens, roof.conditions], [data && data.version, data && data.tokens, data && data.conditions]);
t("resolve: broken data gives an empty set, not an error", [R(null, "Roofing").stages, R({}, "x").stages], [{}, {}]);
t("resolve: it does not change the data it was given", JSON.stringify(fake.generic.novo_lead.items) === JSON.stringify(stages.novo_lead && stages.novo_lead.items), true);

// the config payload carries it, resolved for the business's own trade
const database = makeDb();
database.raw.exec("CREATE TABLE message_templates (template_key TEXT, template_text TEXT);");
database.raw.prepare("INSERT INTO clients (id, name, industry) VALUES ('c1','Casa','Roofing'), ('c2','Other','Pools')").run();
const state = { user: USERS.owner };
const W2 = loadWorker(Object.assign(makeStubs(state), { GM_LEAD_STAGE_NEEDS: fake, DEFAULT_WHATSAPP_TEMPLATES: { partner_referral_share: "x" }, gmGetConfig: async () => ({ target_margin: null }) }),
  { vars: ["GM_ORIGENS", "GM_ROADMAP_STATUSES", "GM_FRENTES", "GM_BASE_OURO_STATUSES", "GM_PARTNER_STATUSES", "GM_JOB_STATUSES"] });
const cfg = async (user, cid) => { state.user = user; const res = await W2.handleGetGmConfig(cid, mkReq({}, {}, "https://w.example/api/clients/" + cid + "/gm/config"), { DB: database.DB }); return { status: res.status, body: await res.json() }; };
let r = typeof W2.handleGetGmConfig === "function" ? await cfg(USERS.owner, "c1") : { status: "no handler", body: {} };
t("GET gm/config: the payload carries stage_needs for the business's own trade", [r.status, r.body.stage_needs && r.body.stage_needs.stages && r.body.stage_needs.stages.novo_lead.items.map((i) => i.key)], [200, ["roof_photo"]]);
t("GET gm/config: the existing keys are still there", [!!r.body.config, !!r.body.method && Array.isArray(r.body.method.stages), typeof r.body.referral_share_template], [true, true, "string"]);
r = typeof W2.handleGetGmConfig === "function" ? await cfg(USERS.otherOwner, "c2") : { body: {} };
t("GET gm/config: another business gets its own (generic) set, never another trade's", r.body.stage_needs && r.body.stage_needs.stages && r.body.stage_needs.stages.novo_lead.items.map((i) => i.key).includes("roof_photo"), false);
t("the Worker imports the file", /import GM_LEAD_STAGE_NEEDS from "\.\.\/data\/lead-stage-needs-v1\.json";/.test(workerSrc), true);

console.log(fails ? "\n" + fails + " FAILED" : "\nALL PASSED");
process.exit(fails ? 1 : 0);
