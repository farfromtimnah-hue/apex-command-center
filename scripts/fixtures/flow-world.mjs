// The real Worker (worker/index.js, whole) running on an in-memory SQLite that
// has the LIVE D1 schema (scripts/fixtures/live-schema-2026-10-30.sql, read from
// the production database's sqlite_master) plus the contract clause library
// seed. Requests go through the real router (handleFetch), so a test exercises
// the routes, the guards and the SQL that ship. Nothing here touches the
// network or the production database.
//
// Used by scripts/test-estimate-contract-flow.mjs.
import { readFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";

const root = new URL("../../", import.meta.url);

// ── The Worker, loaded as a function body ────────────────────────────────
// The Worker is an ES module whose imports are JSON data files and one
// Cloudflare class. Here the data files are read from disk (or left empty
// when the flow never reads them) and the class is a stub.
let cached = null;
export function loadWorker() {
  if (cached) { return cached; }
  let src = readFileSync(new URL("worker/index.js", root), "utf8");
  const real = ["hero-gallery-v1", "hero-gallery-private-v1", "contract-state-riders-v1", "contract-state-checklist-v1", "wallet-card-art-v1", "deletion-registry-v1"];
  src = src.replace(/^import \{ DurableObject \} from "cloudflare:workers";$/m, "var DurableObject = class DurableObject { constructor(s, e) { this.ctx = s; this.env = e; } };");
  // The wizard's pure logic is its own file; fold it in so the Worker still loads as one body.
  src = src.replace(/^import \{[^}]*\} from "\.\/wizard-core\.js";$/m, function () {
    return readFileSync(new URL("worker/wizard-core.js", root), "utf8").replace(/^export \{[^}]*\};\s*$/m, "");
  });
  // The social numbers module, folded in inside its own scope so its helper
  // names can never replace a Worker function of the same name.
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-stats\.mjs";$/m, function (m, names) {
    const stats = readFileSync(new URL("worker/social-stats.mjs", root), "utf8").replace(/^export /gm, "")
      // Its own stage 3 module, folded in the same way, one scope further in.
      .replace(/^import \{([^}]*)\} from "\.\/social-youtube\.mjs";$/m, function (m3, yt) {
        // social-youtube.mjs imports the one upload permission from its own small file (social-youtube-scopes.mjs): folded in one scope further in.
        const ytSrc = readFileSync(new URL("worker/social-youtube.mjs", root), "utf8").replace(/^export /gm, "").replace(/^import \{([^}]*)\} from "\.\/social-youtube-erase\.mjs";$/m, function (m6, er) {
          return "var {" + er + "} = (function () {\n" + readFileSync(new URL("worker/social-youtube-erase.mjs", root), "utf8").replace(/^export /gm, "") + "\nreturn {" + er + "};\n})();";
        }).replace(/^import \{([^}]*)\} from "\.\/social-youtube-scopes\.mjs";$/m, function (m4, sc) {
          return "var {" + sc + "} = (function () {\n" + readFileSync(new URL("worker/social-youtube-scopes.mjs", root), "utf8").replace(/^export /gm, "") + "\nreturn {" + sc + "};\n})();";
        });
        return "var {" + yt + "} = (function () {\n" + ytSrc + "\nreturn {" + yt + "};\n})();";
      })
      // The business rules (worker/social-business.mjs), folded in the same way.
      .replace(/^import \{([^}]*)\} from "\.\/social-business\.mjs";$/m, function (m5, biz) {
        return "var {" + biz + "} = (function () {\n" + readFileSync(new URL("worker/social-business.mjs", root), "utf8").replace(/^export /gm, "") + "\nreturn {" + biz + "};\n})();";
      })
      .replace(/^import \{([^}]*)\} from "\.\/social-insights\.mjs";$/m, function (m2, more) {
        return "var {" + more + "} = (function () {\n" + readFileSync(new URL("worker/social-insights.mjs", root), "utf8").replace(/^export /gm, "") + "\nreturn {" + more + "};\n})();";
      });
    return "var {" + names + "} = (function () {\n" + stats + "\nreturn {" + names + "};\n})();";
  });
  // The business rules the Worker itself imports (worker/index.js: isSocialClientBusiness), folded into their own scope.
  let bizSeen = 0;
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-business\.mjs";$/m, function (m, names) {
    bizSeen++;
    return "var {" + names + "} = (function () {\n" + readFileSync(new URL("worker/social-business.mjs", root), "utf8").replace(/^export /gm, "") + "\nreturn {" + names + "};\n})();";
  });
  if (bizSeen !== 1) { throw new Error("loadWorker: expected exactly one import of ./social-business.mjs in worker/index.js, found " + bizSeen); }
  // The social inbox (worker/social-inbox.mjs, social-collab.mjs and social-inbox-routes.mjs, which import the shared
  // worker/social-meta.mjs): folded into one scope so none of their helper names meets a Worker name.
  const inboxNames = [];
  const inboxPick = function (names) { return names.split(",").map(function (x) { return x.trim(); }).filter(Boolean).map(function (x) { const a = x.split(/\s+as\s+/); inboxNames.push(a[0]); return a.length > 1 ? a[0] + ": " + a[1] : a[0]; }).join(", "); };
  let inboxBody = null;
  const inboxFold = function () {
    if (inboxBody) { return inboxBody; }
    const strip = function (f) { return readFileSync(new URL("worker/" + f, root), "utf8").replace(/^import [^\n]*\n/gm, "").replace(/^export /gm, ""); };
    // Files with helper names of their own (the business rules, the erase function, the client connect and the client
    // route table) each get an inner scope; only their exports are visible to the files folded flat between them.
    const scoped = function (f) {
      const text = strip(f);
      const names = [...readFileSync(new URL("worker/" + f, root), "utf8").matchAll(/^export (?:async function|function|const|let|var) ([A-Za-z0-9_$]+)/gm)].map(function (x) { return x[1]; });
      return "var {" + names.join(", ") + "} = (function () {\n" + text + "\nreturn {" + names.join(", ") + "};\n})();\n";
    };
    const all = scoped("social-business.mjs") + scoped("social-erase.mjs")
      + ["social-meta.mjs", "social-inbox-people.mjs", "social-inbox-kinds.mjs", "social-inbox-comments.mjs", "social-inbox.mjs", "social-collab.mjs", "social-inbox-routes.mjs", "social-inbox-comment-routes.mjs"].map(strip).join("\n")
      + "\n" + scoped("social-ads-constants.mjs") + scoped("social-ads-read.mjs") + scoped("social-connected-by.mjs")   // the ads read and who connected (2027-01-02): each in its own scope
      + "\n" + scoped("social-inbox-redesign-lib.mjs") + scoped("social-inbox-pictures.mjs") + scoped("social-inbox-redesign.mjs")   // the inbox redesign (2026-12-31): each in its own scope
      + "\n" + scoped("social-connect.mjs") + scoped("social-portal.mjs");
    inboxBody = all;
    return inboxBody;
  };
  const inboxVars = [];
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-(?:inbox(?:-routes|-comment-routes|-comments|-redesign)?|collab|connect|connected-by|ads-read|portal|meta)\.mjs";$/gm, function (m, names) { inboxVars.push(inboxPick(names)); return ""; });
  if (inboxVars.length) {
    const wanted = inboxVars.join(", ");
    src = "var {" + wanted + "} = (function () {\n" + inboxFold() + "\nreturn {" + inboxNames.join(", ") + "};\n})();\n" + src;
  }
  // The post scheduler (worker/social-posts-routes.mjs and social-publish-tick.mjs, with the small modules they
  // import): each module folded into its own inner scope, all inside one outer scope, so no helper name meets a Worker name.
  const schedWanted = [];
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-(?:posts-routes|publish-tick)\.mjs";$/gm, function (m, names) { schedWanted.push(names.trim()); return ""; });
  if (schedWanted.length) {
    let parts = "";
    const exportsOf = [];
    for (const f of ["social-meta.mjs", "social-publish.mjs", "social-media.mjs", "social-business.mjs", "social-youtube-scopes.mjs", "social-youtube-erase.mjs", "social-youtube.mjs", "social-youtube-publish.mjs", "social-ads-constants.mjs", "social-ads.mjs", "social-posts-routes.mjs", "social-publish-tick.mjs"]) {
      let text = readFileSync(new URL("worker/" + f, root), "utf8").replace(/^import[\s\S]*?from "[^"]+";\n/gm, "");
      const names = [...text.matchAll(/^export (?:async function|function|const|let|var) ([A-Za-z0-9_$]+)/gm)].map(function (x) { return x[1]; });
      text = text.replace(/^export /gm, "");
      exportsOf.push.apply(exportsOf, names);
      parts += "var {" + names.join(", ") + "} = (function () {\n" + text + "\nreturn {" + names.join(", ") + "};\n})();\n";
    }
    src = "var {" + schedWanted.join(", ") + "} = (function () {\n" + parts + "\nreturn {" + schedWanted.join(", ") + "};\n})();\n" + src;
  }
  // The phone add-on (worker/phone.mjs, no imports): the whole module in its own inner scope, handed to the Worker as PHONE.
  src = src.replace(/^import \* as PHONE from "\.\/phone\.mjs";$/m, function () {
    let text = readFileSync(new URL("worker/phone.mjs", root), "utf8");
    const ex = [...text.matchAll(/^export (?:async function|function|const|let|var|class) ([A-Za-z0-9_$]+)/gm)].map(function (x) { return x[1]; });
    text = text.replace(/^export /gm, "");
    return "var PHONE = (function () {\n" + text + "\nreturn {" + ex.join(", ") + "};\n})();";
  });
  // The Meta call ledger routes (worker/social-meta-calls-routes.mjs and the modules it imports): each module in its own inner scope,
  // all inside one outer scope, so no helper name meets a Worker name. Classes are exported too (Stats).
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-meta-calls-routes\.mjs";$/m, function (m, names) {
    const pick = names.split(",").map(function (x) { return x.trim(); }).filter(Boolean);
    let parts = "";
    for (const f of ["social-meta.mjs", "social-business.mjs", "social-meta-calls.mjs", "social-meta-calls-routes.mjs"]) {
      let text = readFileSync(new URL("worker/" + f, root), "utf8").replace(/^import[\s\S]*?from "[^"]+";\n/gm, "");
      const ex = [...text.matchAll(/^export (?:async function|function|const|let|var|class) ([A-Za-z0-9_$]+)/gm)].map(function (x) { return x[1]; });
      text = text.replace(/^export /gm, "");
      parts += "var {" + ex.join(", ") + "} = (function () {\n" + text + "\nreturn {" + ex.join(", ") + "};\n})();\n";
    }
    return "var {" + pick.join(", ") + "} = (function () {\n" + parts + "\nreturn {" + pick.join(", ") + "};\n})();";
  });
  // The client YouTube connect (worker/social-youtube-connect.mjs and the modules it imports): each module in its own inner
  // scope, all inside one outer scope, so no helper name meets a Worker name. "a as b" in the import is kept.
  src = src.replace(/^import \{([^}]*)\} from "\.\/social-youtube-connect\.mjs";$/m, function (m, names) {
    const pick = names.split(",").map(function (x) { return x.trim(); }).filter(Boolean).map(function (x) { const a = x.split(/\s+as\s+/); return { from: a[0], to: a[1] || a[0] }; });
    let parts = "";
    for (const f of ["social-youtube-scopes.mjs", "social-youtube-erase.mjs", "social-youtube.mjs", "social-business.mjs", "social-publish.mjs", "social-youtube-connect.mjs"]) {
      let text = readFileSync(new URL("worker/" + f, root), "utf8").replace(/^import[\s\S]*?from "[^"]+";\n/gm, "");
      const ex = [...text.matchAll(/^export (?:async function|function|const|let|var) ([A-Za-z0-9_$]+)/gm)].map(function (x) { return x[1]; });
      text = text.replace(/^export /gm, "");
      parts += "var {" + ex.join(", ") + "} = (function () {\n" + text + "\nreturn {" + ex.join(", ") + "};\n})();\n";
    }
    return "var {" + pick.map(function (x) { return x.from === x.to ? x.from : x.from + ": " + x.to; }).join(", ") + "} = (function () {\n" + parts + "\nreturn {" + pick.map(function (x) { return x.from; }).join(", ") + "};\n})();";
  });
  // The shared measure rules (gm-measure.js, a CommonJS file at the repo root) are folded in as a function body.
  src = src.replace(/^import GM_MEASURE from "\.\.\/gm-measure\.js";$/m, function () {
    return "var GM_MEASURE = (function () { var module = { exports: {} }; var window; " + readFileSync(new URL("gm-measure.js", root), "utf8") + "\nreturn module.exports; })();";
  });
  src = src.replace(/^import (\w+) from "([^"]+\.json)";$/gm, function (m, name, rel) {
    const base = rel.replace(/^.*\//, "").replace(/\.json$/, "");
    if (real.indexOf(base) !== -1) { return "var " + name + " = __json(" + JSON.stringify(rel) + ");"; }
    if (base === "guides") { return "var " + name + " = __json(" + JSON.stringify(rel) + ");"; }
    return "var " + name + " = {};";
  });
  // The connector's protocol module is loaded with a dynamic import. Inside new
  // Function a relative path leads nowhere, so it becomes the file's own address.
  let mcpSeen = 0;
  src = src.replace(/import\("\.\/mcp\/index\.mjs"\)/g, function () {
    mcpSeen++;
    return "import(" + JSON.stringify(new URL("worker/mcp/index.mjs", root).href) + ")";
  });
  if (mcpSeen !== 1) { throw new Error("loadWorker: expected exactly one import of ./mcp/index.mjs in worker/index.js, found " + mcpSeen); }
  // The same for the connector's data file, which the revoke hooks load on their own.
  let mcpDataSeen = 0;
  src = src.replace(/import\("\.\/mcp\/data\.mjs"\)/g, function () {
    mcpDataSeen++;
    return "import(" + JSON.stringify(new URL("worker/mcp/data.mjs", root).href) + ")";
  });
  if (mcpDataSeen !== 1) { throw new Error("loadWorker: expected exactly one import of ./mcp/data.mjs in worker/index.js, found " + mcpDataSeen); }
  src = src.replace(/^export class /gm, "class ").replace(/^export default \{/m, "var __default = {");
  const names = ["handleFetch", "contractFill", "contractCompose", "gmEasternToday", "sha256Hex", "contractFillPass", "wizLawyerHtml",
    "pushToUsers", "passkeyNormalizePhone", "billingStripe", "billingAlertRetry", "billingStripeListCheck", "stripeApi", "clientTermsContractProgressRows", "handleGetStripeCharges", "billingReadiness", "billingSignupUnfinished", "movedPortalAnswer", "billingMoveSweep", "billingMoveToken", "legacyCutoverApply", "billingSweep", "billingSettings", "billingSettingsReset", "ipRateKey", "signupSmsMonthlyCap", "signupStartedCleanup", "signupSetupTexts", "signupUnfinishedPaid", "signupOwnerMatchScan", "billingSync", "billingSeatApply", "billingAlert", "billingFulfill", "billingStampSource", "billingCreateAccount", "billingProcessEvent", "affiliateCalc", "affiliateTerms", "appleVerifyJws", "appleMap", "appleBuildJwt", "appleDailyCompare", "handlePostAppleToken", "handlePostAppleTransaction", "handlePostAppleNotifications", "handleBillingApp", "billingAppState", "billingModeFor", "billingAppPlan", "billingStartCheckout", "signupGate", "appleActiveFor", "signupRoute", "signupAppleTransaction", "appleRetireStripe", "billingCheckoutCreate", "billingAccessTick", "billingOwnerCancelled", "billingMonthlyCents", "billingEventRetry", "billingSweep", "billingDailySync", "billingTick", "billingApplyAccess", "accessOffRefusal", "billingIssueToken", "PUBLIC_READ_HITS", "billingStopForDeletion", "billingCancelIntentSweep", "billingRead", "clientAccessSet", "clientAccessState", "signupNormalizePhone", "signupOwnerMatch", "thumbtackProcessEvent", "reminderTextDispatch", "reminderTextQueueTick", "reminderTextRepliesRetry", "docPdfMintToken", "walletBuildPkpass", "walletCrc32", "walletCardFaces", "closureTick", "executeBusinessDeletion", "planBusinessDeletion", "deletionFileKeys", "businessRecordCancel", "businessRestart", "closureDates", "closureYmdAddYear", "deletionGate", "deletionConsultingHistory", "closurePushOne", "deletionRegistry", "closureStageReady", "passkeyCreateInvite", "deletionStytchRemove", "MCP_REFUSED", "MCP_ALERTED", "MCP_ALERT_HOURLY", "MCP_ALLOWED_BUSINESSES", "MCP_PASTED_CLIENT_ID", "mcpAlert", "mcpPurge", "MCP_TOOL_HANDLERS", "MCP_FINANCE_KEYS", "gmEstHeadlineOption", "gmEstDerivedStatus", "gmPricingComputed", "SELLER_COST_KEYS", "SELLER_ALWAYS_HIDDEN_KEYS", "GM_STAGES", "GM_JOB_STATUSES", "GM_EST_STATUSES", "GM_PRICING_KINDS", "LEAD_CONTACT_METHODS", "LEAD_CONTACT_RESULTS", "GM_FINANCE_STATUSES", "mcpAddRows", "mcpSettings", "MCP_LIMITS", "mcpSafeAnswer", "handleMetaWebhookRoute", "handleMetaDeletionRoute", "bsRoute", "handleFetchRoutes", "mcpUnavailable", "mcpBusy", "mcpProtocolAnswer", "AUTH_CACHE", "DEFAULT_ORIGIN", "MCP_CLIENT_ID", "MCP_REDIRECT_URI", "mcpRevokeFor", "MCP_CODE_CLIENT_ID", "mcpLoopbackOk", "mcpPairOk", "mcpAppOf", "mcpActionCall", "MCP_ACTION_ENV_CUT", "handlePutGmEvent", "MCP_TOOL_ROUTES", "MCP_APP_READ_TOOLS", "twilioSendSms", "reminderTextSend", "sendWebPush", "sendApns", "stripeApiV2", "stripeGet", "apxStripePost", "getZohoMailAccessToken", "pollForwardedBillEmails", "handlePostGmPersonStatus", "handlePostGmPersonDeviceEvent", "handlePostGmPersonPasskeyRevoke", "handlePostGmPersonRole", "handlePostClientChangePassword", "loginStopLostPassword", "handlePostClientLoginCreate", "handlePostGmOldLoginStatus",
    // Connector Build A fixes (2026-12-29): every function that holds an outside call (scripts/test-connector-outbound.mjs).
    "firefliesGraphQL", "taskVoiceTranscribe", "handlePostTasksVoice", "gmVcardPhotoBytes", "sellerWalletImages", "handlePostContractTranscribe", "docPdfLaunch", "docPdfRender", "handlePostGmWizardLawyerPdf", "handlePostSummarize", "handlePostSessionsVoice", "handleGoogleOAuthCallback", "getGoogleAccessToken", "handlePostGoogleCalendarEvent", "listGoogleCalendarEvents", "handleZohoOAuthCallback", "handleZohoMailOAuthCallback", "getZohoAccessToken", "taskVoiceAskClaude", "handlePostFinanceStatementUpload", "handleGetInvoices", "handleGetInvoicePackageCheck", "handlePostInvoiceMarkSent", "handleGetInvoiceItems", "handlePutInvoiceItems", "handlePostReconciliationMatchInvoice", "handleGetInvoiceRenderData", "stytchCall", "plaidFetch", "handlePostFinanceNewCategorizationRun", "billEmailAskClaude", "handlePostGmWizardWebsite", "handleGetGmWizardLogo", "getGoogleDriveAccessToken", "handleGoogleDriveOAuthCallback", "pollWatchedFiles", "handleGoogleDriveDiagnose", "matchBottleneckPatterns", "gmContractOwnTemplateAskClaude", "vendorQuestionAskClaude", "clientTermsAskClaude", "clientTermsInterpretNote", "handlePostHelpAsk", "handlePostHelpSuggest", "handlePostSupportMessage", "getHourlyForecast", "handleGetAffInstagram", "handleGetMetaCallback", "metaLeadAdRead", "metaSubscribePage", "metaProcessEvent", "computeSheetDrift", "thumbtackTokenCall", "thumbtackApi", "abcFetch", "geocodeAddress", "gmLeadGeocodeIfNeeded", "gmWeatherDayVerdict", "verifyFirebaseToken", "socialDeps", "notifyNicoleTelegram", "abcSettings", "thumbtackSettings", "pollForwardedBillEmailOne", "gmLeadGeocodeOff", "handleBsSocial", "handleSocialGoogleCallback"];
  // A name this Worker does not define yet is undefined, not a crash (the billing helpers arrive phase by phase).
  const body = src + "\nreturn { default: __default, " + names.map(function (n) { return n + ": (typeof " + n + " === 'undefined' ? undefined : " + n + ")"; }).join(", ") + " };";
  const loadJson = function (rel) {
    const u = new URL(rel.replace(/^\.\.\//, ""), root);
    return existsSync(u) ? JSON.parse(readFileSync(u, "utf8")) : {};
  };
  cached = new Function("__json", body)(loadJson);
  return cached;
}

// ── D1-shaped wrapper over node:sqlite ───────────────────────────────────
function clean(v) {
  if (v === undefined) { throw new Error("D1 shim: undefined bound (D1 rejects it too)"); }
  if (v === true) { return 1; }
  if (v === false) { return 0; }
  return v;
}
function makeDb(opts) {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("scripts/fixtures/live-schema-2026-10-30.sql", root), "utf8"));
  // The migration of this build (the live database gets it once, before the Worker deploy).
  db.exec(readFileSync(new URL("migrations/2026-10-30_estimate_company_presign.sql", root), "utf8"));
  // The clause library the live database holds.
  db.exec(readFileSync(new URL("migrations/contracts_a_library.sql", root), "utf8"));
  db.exec(readFileSync(new URL("migrations/2026-12-08_job_run_by.sql", root), "utf8"));
  // The lead card redesign (migrations/lead_card_redesign.sql): the live database gets it once, before the Worker deploy.
  db.exec(readFileSync(new URL("migrations/lead_card_redesign.sql", root), "utf8"));
  ((opts && opts.migrations) || []).forEach(function (m) { db.exec(readFileSync(new URL(m, root), "utf8")); });
  function prepared(sql, args) {
    return {
      bind: function () { return prepared(sql, Array.prototype.slice.call(arguments).map(clean)); },
      first: async function () { const st = db.prepare(sql); const r = st.get.apply(st, args); return r === undefined ? null : Object.assign({}, r); },
      all: async function () { const st = db.prepare(sql); return { results: st.all.apply(st, args).map(function (r) { return Object.assign({}, r); }) }; },
      run: async function () { const st = db.prepare(sql); const r = st.run.apply(st, args); return { meta: { changes: Number(r.changes) } }; },
      _sync: function () {
        const st = db.prepare(sql);
        // A SELECT in a batch answers its rows, as D1 does.
        if (/^\s*SELECT\b/i.test(sql)) { return { results: st.all.apply(st, args).map(function (r) { return Object.assign({}, r); }), meta: { changes: 0 } }; }
        const r = st.run.apply(st, args); return { meta: { changes: Number(r.changes) } };
      }
    };
  }
  const DB = {
    prepare: function (sql) { return prepared(sql, []); },
    batch: async function (stmts) {
      db.exec("BEGIN");
      try { const out = stmts.map(function (s) { return s._sync(); }); db.exec("COMMIT"); return out; }
      catch (e) { db.exec("ROLLBACK"); throw e; }
    }
  };
  return {
    DB: DB, raw: db,
    q: function (sql) { const st = db.prepare(sql); return st.all.apply(st, Array.prototype.slice.call(arguments, 1)).map(function (r) { return Object.assign({}, r); }); },
    one: function (sql) { const st = db.prepare(sql); const r = st.get.apply(st, Array.prototype.slice.call(arguments, 1)); return r === undefined ? null : Object.assign({}, r); },
    x: function (sql) { const st = db.prepare(sql); return st.run.apply(st, Array.prototype.slice.call(arguments, 1)); }
  };
}

// A minimal R2: put, get, delete.
function makeAssets() {
  const m = new Map();
  return {
    m: m,
    put: async function (k, v) { m.set(k, typeof v === "string" ? v : (v instanceof Uint8Array ? v : new TextEncoder().encode(String(v)))); },
    get: async function (k) {
      if (!m.has(k)) { return null; }
      const v = m.get(k);
      const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v;
      return { body: bytes, text: async function () { return new TextDecoder().decode(bytes); }, arrayBuffer: async function () { return bytes.buffer; }, json: async function () { return JSON.parse(new TextDecoder().decode(bytes)); } };
    },
    delete: async function (k) { (Array.isArray(k) ? k : [k]).forEach(function (x) { m.delete(x); }); },
    list: async function () { return { objects: [] }; }
  };
}

const sha = function (s) { return createHash("sha256").update(s).digest("hex"); };
export function token(n) { return String(n).padStart(2, "0").repeat(24).slice(0, 48).replace(/[^a-f0-9]/g, "a"); }
export function ymd(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

// ── A client with an owner, an authorized seller and a seller who may not sign ──
export function newWorld(opts) {
  opts = opts || {};
  const d = makeDb(opts);
  const W = loadWorker();
  const env = Object.assign({ DB: d.DB, ASSETS: makeAssets(), FIREBASE_PROJECT_ID: "test" }, opts.env || {});
  const CID = "client-1";
  d.x("INSERT INTO clients (id, name, owners, status, language, phone, email) VALUES (?, 'Sunrise Builders', 'Pat Owner', 'active', 'en', '8135550100', 'office@sunrise.test')", CID);
  const logins = [["owner1", "client", null, "tok-owner"], ["seller-sam", "seller", "Sam Seller", "tok-sam"], ["seller-nina", "seller", "Nina NoSign", "tok-nina"]];
  logins.forEach(function (l) {
    d.x("INSERT INTO client_logins (username, client_id, password_hash, must_change_password, role, seller_name) VALUES (?, ?, 'x', 0, ?, ?)", l[0], CID, l[1], l[2]);
  });
  d.x("INSERT INTO contract_client_settings (client_id, trades_json, builds_pools, defaults_json, signers_json, owner_signer_name, owner_signer_phone, source, values_json) VALUES (?, ?, 0, '{}', ?, 'Pat Owner', '8135550100', 'apex', ?)",
    CID, JSON.stringify(opts.trades || ["general"]), JSON.stringify([{ name: "Sam Seller", username: "seller-sam", phone: "8135550123" }]), JSON.stringify(opts.settingsValues || {}));
  d.x("INSERT INTO gm_doc_settings (client_id, legal_name, address, phone, email, license_numbers, payment_methods_json, estimate_valid_days, default_terms_days, late_fee_annual_pct, late_fee_grace_days, setup_completed_at) VALUES (?, 'Sunrise Builders LLC', '100 Bay St, Tampa, FL 33602', '8135550100', 'office@sunrise.test', ?, ?, 30, 0, 18, 5, datetime('now'))",
    CID, JSON.stringify(["CBC1259999"]), JSON.stringify({ zelle: "pay@sunrise.test", check: "Sunrise Builders LLC" }));

  // What Apex staff load once for everyone (the Recovery Fund block of the Florida notice).
  d.x("INSERT INTO contract_admin_settings (key, value, set_by) VALUES ('recovery_fund_contact_block', 'Recovery Fund contact block (test value)', 'test')");

  const tokens = {};
  const expires = new Date(Date.now() + 3600000).toISOString();
  logins.forEach(function (l) {
    const t = "capt_" + sha(l[3]).slice(0, 40);
    tokens[l[0]] = t;
    d.x("INSERT INTO client_auth_tokens (token_hash, client_id, username, expires_at) VALUES (?, ?, ?, ?)", sha(t), CID, l[0], expires);
  });

  let n = 100;
  const world = {
    W: W, env: env, d: d, CID: CID, tokens: tokens, errors: [],
    // ── requests through the real router ──
    call: async function (method, path, body, who) {
      const headers = { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113." + (n % 250), "User-Agent": "TestBrowser/1.0" };
      if (who) { headers.Authorization = "Bearer " + tokens[who]; }
      const req = new Request("https://apex-api.test" + path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const waits = [];
      const res = await W.handleFetch(req, env, { waitUntil: function (p) { waits.push(p); } });
      await Promise.all(waits);
      let json = null;
      const text = await res.text();
      try { json = JSON.parse(text); } catch (e) { json = null; }
      return { status: res.status, json: json, text: text };
    },
    gm: function (method, rest, body, who) { return world.call(method, "/api/clients/" + CID + "/gm/" + rest, body, who || "owner1"); },
    // ── data ──
    lead: function (o) {
      o = Object.assign({ cliente: "Jordan Rivers", telefone: "8135550111", email: "jordan@example.test", address: "12 Main St, Tampa, FL 33602", city: "Tampa", vendedor: "Sam Seller" }, o || {});
      const id = "lead-" + (++n);
      d.x("INSERT INTO gm_leads (id, client_id, cliente, telefone, email, address, city, vendedor, estagio) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Estimate')", id, CID, o.cliente, o.telefone, o.email, o.address, o.city, o.vendedor);
      return id;
    },
    estimate: function (leadId, o) {
      o = Object.assign({ mode: "single", price: 1250000, email: "jordan@example.test", phone: "8135550111", address: "12 Main St, Tampa, FL 33602", name: "Jordan Rivers", jobName: "Paver patio",
        schedule: [{ label: "Deposit", pct: 30 }, { label: "Mid-project", pct: 40 }, { label: "Completion", pct: 30 }], prices: null }, o || {});
      const id = "est-" + (++n), tok = token(n);
      const num = "EST-" + String(n).padStart(4, "0");
      d.x("INSERT INTO gm_estimates (id, client_id, lead_id, number, revision, status, mode, job_name, customer_name, customer_email, customer_phone, customer_address, valid_until, schedule_json, public_token, created_by) VALUES (?, ?, ?, ?, 1, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'test')",
        id, CID, leadId, num, o.mode, o.jobName, o.name, o.email, o.phone, o.address, ymd(30), JSON.stringify(o.schedule), tok);
      const opts2 = o.mode === "tiered" ? [["best", o.prices ? o.prices[0] : 1500000], ["good", o.prices ? o.prices[1] : 900000]] : [["single", o.price]];
      const optionIds = [];
      opts2.forEach(function (p, i) {
        const oid = "opt-" + id + "-" + i;
        optionIds.push(oid);
        d.x("INSERT INTO gm_estimate_options (id, estimate_id, tier, label, sort_order, subtotal_cents, total_cents) VALUES (?, ?, ?, ?, ?, ?, ?)", oid, id, p[0], p[0], i, p[1], p[1]);
        d.x("INSERT INTO gm_estimate_items (id, estimate_id, option_id, category, item_name, line_type, qty, unit, rate_cents, amount_cents, sort_order) VALUES (?, ?, ?, 'Work', ?, 'standard', 1, NULL, ?, ?, 0)", "it-" + oid, id, oid, o.jobName, p[1], p[1]);
      });
      return { id: id, token: tok, number: num, optionIds: optionIds, leadId: leadId };
    },
    pub: async function (method, path, body) {
      return world.call(method, "/api/public" + path, body);
    }
  };
  return world;
}
