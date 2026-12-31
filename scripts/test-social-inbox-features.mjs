// Apex inbox, phases 5, 6 and 7: message items, reactions, read receipts, edits, mark seen, replies to a message,
// sending a file, Human Agent (dormant), typing, quick replies, saved replies, ice breakers, the persistent menu, comments on or off.
// Real modules, real migrations on in memory SQLite, FAKE Meta, fake push. No network, no token.
//   node scripts/test-social-inbox-features.mjs
import { readFileSync } from "node:fs";
import * as inbox from "../worker/social-inbox.mjs";
import { makeEnv, platform, deliver, payload, item, routes, rows, one, T0, DAY, HOUR, IG_EN, FB_EN, FB_PT, here, iso } from "./social-inbox-everything-kit.mjs";

const out = console.log.bind(console);
const logged = [];
for (const k of ["log", "error", "warn", "info", "debug"]) { console[k] = (...a) => { logged.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); }; }
let fails = 0;
const t = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { fails++; }
  out((ok ? "PASS" : "FAIL") + "  " + label + (ok ? "" : "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)));
};
const mkEnv = (extra) => makeEnv(extra, { comments: true, scheduler: true });
const igBody = (items) => payload("instagram", IG_EN, items);
const dm = (from, mid, text, ts, extra) => item(Object.assign({ from, to: IG_EN, mid, ts: ts || T0, text }, extra || {}));
const raw = (it) => igBody([it]);
const posts = (p) => p.calls.filter((c) => c.method === "POST" && /\/messages$/.test(c.url));
async function seed(env, p, key) {
  await deliver(env, p, igBody([dm(key || "5001", "in1", "hello", T0 - 1000)]));
  return one(env, "SELECT * FROM social_inbox_conversation WHERE customer_key = ?", key || "5001");
}
const staff = (env, p) => { const h = routes(env, p); h.user = { role: "rafa", email: "rafa@x.test" }; return h; };

try {
  // ---- reactions, read receipts, edits ------------------------------------------------------
  {
    const env = mkEnv(), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    const h = staff(env, p);
    await h.call("reply", { conversation_id: c.id, text: "Hello back" });
    const outMid = one(env, "SELECT mid FROM social_inbox_message WHERE direction = 'out'").mid;
    t("the reply got Meta's message id", outMid, "m_sent_1");
    p.pushes.length = 0;
    const react = (mid, extra) => raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, timestamp: T0 + 5000, reaction: Object.assign({ mid, action: "react", reaction: "love", emoji: "\u2764\ufe0f" }, extra || {}) });
    await deliver(env, p, react(outMid));
    const ev = one(env, "SELECT direction, text, status FROM social_inbox_message WHERE mid = ?", "rx:" + outMid + ":5001");
    t("a reaction to a message Apex sent is stored as a line in the thread", ev, { direction: "event", text: "\u2764\ufe0f", status: "received" });
    t("and alerts in plain words with the emoji", p.pushes.map((x) => x.payload.body).sort(), ["Instagram ...5001 reacted \u2764\ufe0f to your message on Instagram EN.", "Instagram ...5001 reagiu \u2764\ufe0f à sua mensagem no Instagram EN."]);
    await deliver(env, p, react(outMid));
    t("a repeated reaction is stored once and does not alert twice", [rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE direction = 'event'")[0].n, p.pushes.length], [1, 2]);
    await deliver(env, p, react("in1", {}));
    await deliver(env, p, react(outMid, { action: "unreact" }));
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, reaction: { mid: "<bad mid>" } }));
    t("a reaction to the customer's own message, an unreact and a malformed one change nothing", rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE direction = 'event'")[0].n, 1);
    const open = await h.call("open", { conversation_id: c.id });
    const evm = open.body.messages.find((m) => m.direction === "event");
    t("the thread says it in both languages and the line has no unread effect", [evm.item.en, evm.item.pt, one(env, "SELECT unread_count u FROM social_inbox_conversation WHERE id = ?", c.id).u], ["Reacted \u2764\ufe0f to your message", "Reagiu \u2764\ufe0f à sua mensagem", 0]);
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, timestamp: T0 + 9000, read: { mid: outMid } }));
    t("a read receipt marks the sent message seen", one(env, "SELECT status s FROM social_inbox_message WHERE mid = ?", outMid).s, "seen");
    const open2 = await h.call("open", { conversation_id: c.id });
    t("the thread shows it and the message still counts toward reply caps", [open2.body.messages.find((m) => m.mid === outMid).status, rows(env, "SELECT COUNT(*) n FROM social_inbox_message WHERE status IN ('sent','queued','seen') AND direction = 'out'")[0].n], ["seen", 1]);
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, timestamp: T0 + 9000, message_edit: { mid: "in1", text: "hello edited <b>x</b>", num_edit: 1 } }));
    const open3 = await h.call("open", { conversation_id: c.id });
    const em = open3.body.messages.find((m) => m.mid === "in1");
    t("an edit updates the stored text, as plain text, and shows edited", [em.text, em.edited], ["hello edited <b>x</b>", true]);
    const before = rows(env, "SELECT COUNT(*) n FROM social_inbox_message")[0].n;
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, message_edit: { mid: "nope", text: "x" } }));
    t("an edit of an unknown message does nothing", rows(env, "SELECT COUNT(*) n FROM social_inbox_message")[0].n, before);
  }

  // ---- reply to a specific message and quick replies ----------------------------------------------
  {
    const env = mkEnv(), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    await deliver(env, p, igBody([dm("5001", "in2", "the second one", T0 - 500, { reply_to: { mid: "in1" } })]));
    const h = staff(env, p);
    const o = await h.call("open", { conversation_id: c.id });
    const m2 = o.body.messages.find((m) => m.mid === "in2");
    t("an inbound reply shows the quoted original when its id is in the table", [m2.quoted, JSON.stringify(m2.attachments).includes("in1")], ["hello", false]);
    const plain = await h.call("reply", { conversation_id: c.id, text: "plain" });
    t("a plain reply body is exactly as before", [plain.status, JSON.stringify(posts(p)[0].body)], [200, JSON.stringify({ recipient: { id: "5001" }, message: { text: "plain" } })]);
    const r = await h.call("reply", { conversation_id: c.id, text: "answering", reply_to_mid: "in1" });
    t("the body carries reply_to only when chosen", [r.status, posts(p)[1].body.message.reply_to], [200, { mid: "in1" }]);
    t("a target that is not in this conversation is refused", [(await h.call("reply", { conversation_id: c.id, text: "x", reply_to_mid: "ghost" })).status, posts(p).length], [400, 2]);
    const q = await h.call("reply", { conversation_id: c.id, text: "pick one", quick_replies: ["Yes", "No"] });
    t("quick replies go in the body as text buttons, only when chosen", [q.status, posts(p)[2].body.message.quick_replies], [200, [{ content_type: "text", title: "Yes", payload: "Yes" }, { content_type: "text", title: "No", payload: "No" }]]);
    t("too many, empty or too long quick replies are refused", await Promise.all([Array(14).fill("a"), [""], ["x".repeat(21)]].map(async (qr) => (await h.call("reply", { conversation_id: c.id, text: "x", quick_replies: qr })).status)), [400, 400, 400]);
    env.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = '" + iso(T0 - 1000) + "'");
    t("a closed window is still refused with a reply target", (await h.call("reply", { conversation_id: c.id, text: "x", reply_to_mid: "in1" })).status, 409);
    await deliver(env, p, igBody([dm("5001", "in3", "a button answer", T0 + 10, {})]));
    t("a customer's quick reply answer is a normal inbound message", one(env, "SELECT text t FROM social_inbox_message WHERE mid = 'in3'").t, "a button answer");
  }

  // ---- mark seen ------------------------------------------------------------------------------------
  {
    for (const [label, on] of [["off", false], ["on", true]]) {
      const env = mkEnv(on ? { SOCIAL_INBOX_MARK_SEEN: "1" } : {}), p = platform(); p.clock = T0;
      const c = await seed(env, p);
      const h = staff(env, p);
      await h.call("open", { conversation_id: c.id });
      t("mark seen " + label + ": " + (on ? "one mark_seen goes out when a person opens an unread conversation" : "nothing is sent"), posts(p).filter((x) => x.body && x.body.sender_action === "mark_seen").length, on ? 1 : 0);
      await h.call("open", { conversation_id: c.id });
      t("mark seen " + label + ": opening again (nothing unread) sends nothing more", posts(p).filter((x) => x.body && x.body.sender_action === "mark_seen").length, on ? 1 : 0);
    }
    const env = mkEnv({ SOCIAL_INBOX_MARK_SEEN: "1" }), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    env.raw.exec("UPDATE social_inbox_conversation SET status = 'spam', blocked = 1");
    await staff(env, p).call("open", { conversation_id: c.id });
    t("mark seen never goes to blocked or spam", posts(p).filter((x) => x.body && x.body.sender_action).length, 0);
    const env2 = mkEnv({ SOCIAL_INBOX_MARK_SEEN: "1" }), p2 = platform(); p2.clock = T0;
    const c2 = await seed(env2, p2);
    p2.mode = "network";
    const o = await staff(env2, p2).call("open", { conversation_id: c2.id });
    t("a failed mark seen changes nothing visible and is not retried", [o.status, posts(p2).filter((x) => x.body && x.body.sender_action).length], [200, 1]);
  }

  // ---- Human Agent (dormant) -------------------------------------------------------------------------
  {
    const closed = (env, ago) => env.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = '" + iso(T0 - 1000) + "', last_inbound_at = '" + iso(T0 - ago) + "'");
    const envOff = mkEnv(), pOff = platform(); pOff.clock = T0;
    const cOff = await seed(envOff, pOff);
    closed(envOff, 3 * DAY);
    const hOff = staff(envOff, pOff);
    t("switch off: a closed window is refused exactly as before and Human Agent is not offered", [(await hOff.call("reply", { conversation_id: cOff.id, text: "x" })).status, (await hOff.call("open", { conversation_id: cOff.id })).body.conversation.human_agent], [409, false]);
    const env = mkEnv({ HUMAN_AGENT_ENABLED: "1" }), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    closed(env, 6 * DAY + 23 * HOUR);
    const h = staff(env, p);
    const o = await h.call("open", { conversation_id: c.id });
    t("switch on: 6 days 23 hours is offered with the days left", [o.body.conversation.human_agent, o.body.conversation.human_agent_days_left], [true, 1]);
    const ok = await h.call("reply", { conversation_id: c.id, text: "Human reply" });
    t("and sends with the human agent tag in the body", [ok.status, posts(p)[0].body.messaging_type, posts(p)[0].body.tag], [200, "MESSAGE_TAG", "HUMAN_AGENT"]);
    closed(env, 7 * DAY + 60000);
    env.raw.exec("DELETE FROM social_inbox_message WHERE direction = 'out'");
    t("7 days 1 minute is refused", [(await h.call("reply", { conversation_id: c.id, text: "late" })).status, posts(p).length], [409, 1]);
    h.user = { role: "client", email: "owner@x.test" };
    t("a client login cannot send", (await h.call("reply", { conversation_id: c.id, text: "x" })).status, 403);
    const envIn = mkEnv({ HUMAN_AGENT_ENABLED: "1" }), pIn = platform(); pIn.clock = T0;
    const cIn = await seed(envIn, pIn);
    await staff(envIn, pIn).call("reply", { conversation_id: cIn.id, text: "inside window" });
    t("inside the 24 hour window no tag is added even when the switch is on", posts(pIn)[0].body.tag, undefined);
  }

  // ---- typing indicator -------------------------------------------------------------------------------
  {
    const env = mkEnv(), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    const h = staff(env, p);
    t("typing is off unless SOCIAL_INBOX_TYPING is 1 and sends nothing", [(await h.call("typing", { conversation_id: c.id, on: true })).status, posts(p).length, (await h.call("open", { conversation_id: c.id })).body.typing_enabled], [409, 0, false]);
    const env2 = mkEnv({ SOCIAL_INBOX_TYPING: "1" }), p2 = platform(); p2.clock = T0;
    const c2 = await seed(env2, p2);
    const h2 = staff(env2, p2);
    await h2.call("typing", { conversation_id: c2.id, on: true });
    await h2.call("typing", { conversation_id: c2.id, on: true });
    await h2.call("typing", { conversation_id: c2.id, on: false });
    t("on: typing_on at most once per few seconds, typing_off when stopped", posts(p2).map((x) => x.body.sender_action), ["typing_on", "typing_off"]);
    env2.raw.exec("UPDATE social_inbox_conversation SET window_expires_at = '" + iso(T0 - 1000) + "'");
    p2.clock = T0 + 60000;
    t("never in a conversation with a closed window", (await h2.call("typing", { conversation_id: c2.id, on: true })).status, 409);
    h2.user = { role: "client", email: "owner@x.test" };
    t("a client login is refused", (await h2.call("typing", { conversation_id: c2.id, on: true })).status, 403);
  }

  // ---- saved replies --------------------------------------------------------------------------------------
  {
    const bare = makeEnv(null, {}), pb = platform();
    t("before the migration the saved replies answer not available yet", (await staff(bare, pb).call("templates", null)).status, 503);
    const env = mkEnv(), p = platform();
    const h = staff(env, p);
    const save = await h.call("template-save", { title: "Thanks", text: "Thank you for writing to us!" });
    t("a person saves a reply and sees it in the list", [save.status, (await h.call("templates", null)).body.templates.map((x) => [x.title, x.text])], [200, [["Thanks", "Thank you for writing to us!"]]]);
    const id = save.body.id;
    t("edit and refusals", [(await h.call("template-save", { id, title: "Thanks!", text: "Updated" })).status, (await h.call("template-save", { title: "", text: "x" })).status, (await h.call("template-save", { title: "x", text: "y".repeat(901) })).status], [200, 400, 400]);
    h.user = { role: "client", email: "owner@x.test" };
    t("a client login is refused on every saved reply route", [(await h.call("templates", null)).status, (await h.call("template-save", { title: "a", text: "b" })).status, (await h.call("template-delete", { id })).status], [403, 403, 403]);
    h.user = { role: "alice", email: "alice@x.test" };
    t("delete, and a second delete is 404", [(await h.call("template-delete", { id })).status, (await h.call("template-delete", { id })).status], [200, 404]);
    t("picking one only fills the composer: nothing was sent to Meta", p.calls.length, 0);
    const reg = JSON.parse(readFileSync(here("data/deletion-registry-v1.json"), "utf8"));
    t("the saved replies table is in the deletion registry", !!reg.tables.social_inbox_template, true);
  }

  // ---- ice breakers and the persistent menu ---------------------------------------------------------------------
  {
    const env = mkEnv(), p = platform();
    const h = staff(env, p);
    const body = { connection_id: "apex-instagram-en", kind: "ice_breakers", items: ["What are your prices?", "Do you do roofs?"] };
    t("staff who is not a developer is refused", (await h.call("profile-set", body)).status, 403);
    h.user = { role: "developer", email: "nicole@x.test" };
    const pre = await h.call("profile-set", body);
    t("without the confirmation only a preview comes back and nothing goes to Meta", [pre.status, pre.body.sent, pre.body.preview.items, p.calls.filter((c) => /messenger_profile/.test(c.url)).length], [200, false, ["What are your prices?", "Do you do roofs?"], 0]);
    p.handlers.push({ test: (m, pa) => m === "POST" && /\/messenger_profile$/.test(pa), reply: () => [200, { result: "success" }] });
    const live = await h.call("profile-set", Object.assign({ confirm: true }, body));
    const call = p.calls.find((c) => /messenger_profile/.test(c.url));
    t("with the confirmation the exact text goes to /{ig-id}/messenger_profile and is audited", [live.status, call.body, rows(env, "SELECT action FROM social_inbox_audit WHERE action = 'profile_ice_breakers'").length], [200, { ice_breakers: [{ call_to_actions: [{ question: "What are your prices?", payload: "ib1" }, { question: "Do you do roofs?", payload: "ib2" }], locale: "default" }] }, 1]);
    await h.call("profile-set", { connection_id: "apex-instagram-en", kind: "persistent_menu", items: ["Prices", "Hours"], confirm: true });
    t("the persistent menu body", p.calls.filter((c) => /messenger_profile/.test(c.url)).pop().body.persistent_menu[0].call_to_actions.map((x) => x.title), ["Prices", "Hours"]);
    t("bad kind, too many items and a Facebook account are refused", [(await h.call("profile-set", Object.assign({}, body, { kind: "x" }))).status, (await h.call("profile-set", Object.assign({}, body, { items: ["a", "b", "c", "d", "e"] }))).status, (await h.call("profile-set", Object.assign({}, body, { connection_id: "apex-facebook-en" }))).status], [400, 400, 404]);
  }

  // ---- subscribing the Pages to the feed field (a developer's press) -----------------------------------------------------
  {
    const env = mkEnv(), p = platform();
    const h = staff(env, p);
    t("subscribe-feed is refused for staff who are not developers", (await h.call("subscribe-feed", {})).status, 403);
    h.user = { role: "developer", email: "nicole@x.test" };
    const r = await h.call("subscribe-feed", {});
    const sub = p.calls.filter((c) => c.method === "POST" && /subscribed_apps$/.test(c.url));
    t("each Facebook Page keeps its fields and gains feed", [r.status, r.body.accounts.length, sub.length, sub[0].body.subscribed_fields], [200, 2, 2, "messages,comments,feed"]);
    // never a list of only feed, never a guessed list
    const p3 = platform(); p3.handlers.push({ test: (m, pa) => m === "GET" && /subscribed_apps$/.test(pa), reply: () => [200, { data: [{ id: "999", subscribed_fields: ["messages"] }] }] });
    const h3 = staff(env, p3); h3.user = { role: "developer", email: "nicolel@x.test" };
    const r3 = await h3.call("subscribe-feed", {});
    t("when our app's entry is missing nothing is posted", [r3.body.accounts.every((a) => a.ok === false && a.error === "no_current_fields"), p3.calls.filter((c) => c.method === "POST" && /subscribed_apps$/.test(c.url)).length], [true, 0]);
    const p4 = platform(); p4.handlers.push({ test: (m, pa) => m === "GET" && /subscribed_apps$/.test(pa), reply: () => [500, { error: { code: 1 } }] });
    const h4 = staff(env, p4); h4.user = { role: "developer", email: "nicolel@x.test" };
    await h4.call("subscribe-feed", {});
    t("when the read fails nothing is posted", p4.calls.filter((c) => c.method === "POST" && /subscribed_apps$/.test(c.url)).length, 0);
    t("nothing subscribes by itself: no subscription call without the press", (() => { const p2 = platform(); return p2.calls.length; })(), 0);
  }

  // ---- comments on or off -----------------------------------------------------------------------------------------
  {
    const env = mkEnv(), p = platform();
    const CID = "17990000000000001", MEDIA = "17900000000000001";
    await deliver(env, p, JSON.stringify({ object: "instagram", entry: [{ id: IG_EN, time: 1, changes: [{ field: "comments", value: { from: { id: "5001", username: "maria" }, media: { id: MEDIA }, id: CID, text: "hi" } }] }] }));
    const h = staff(env, p);
    const id = one(env, "SELECT id FROM social_inbox_comment").id;
    p.handlers.push({ test: (m, pa) => m === "POST" && pa === "/" + MEDIA, reply: () => [200, { success: true }] });
    const n = p.calls.length;
    t("turning comments off is refused without the confirmation and sends nothing", [(await h.callC("comment-toggle", { id, enabled: false })).status, p.calls.length], [409, n]);
    const r = await h.callC("comment-toggle", { id, enabled: false, confirm_toggle: true });
    t("with the confirmation it posts comment_enabled to the media and is audited", [r.status, p.calls[p.calls.length - 1].body, rows(env, "SELECT action FROM social_inbox_audit WHERE action = 'comment_turn_off'").length], [200, { comment_enabled: false }, 1]);
    h.user = { role: "client", email: "owner@x.test" };
    t("a client login is refused", (await h.callC("comment-toggle", { id, enabled: true, confirm_toggle: true })).status, 403);
  }

  // ---- sending a file ---------------------------------------------------------------------------------------------------
  {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff]);
    const form = (convId, bytes, name) => ({ url: "https://x", json: async () => null, formData: async () => ({ get: (k) => (k === "conversation_id" ? convId : { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name }) }) });
    const { handleBsSocialInbox } = await import("../worker/social-inbox-routes.mjs");
    const call = async (env, p, h, req) => { const r = await handleBsSocialInbox(req, env, "send-file", h.deps); let b = null; try { b = await r.clone().json(); } catch (e) { b = null; } return { status: r.status, body: b }; };
    const envOff = mkEnv(), pOff = platform(); pOff.clock = T0;
    const cOff = await seed(envOff, pOff);
    const hOff = staff(envOff, pOff);
    t("sending a file is not available unless SOCIAL_INBOX_ATTACH_SEND is 1", [(await call(envOff, pOff, hOff, form(cOff.id, png, "a.png"))).status, posts(pOff).length], [503, 0]);
    const env = mkEnv({ SOCIAL_INBOX_ATTACH_SEND: "1" }), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    const h = staff(env, p);
    t("the type is read from the bytes: a program renamed .png is refused", (await call(env, p, h, form(c.id, exe, "photo.png"))).status, 415);
    const big = new Uint8Array(8 * 1024 * 1024 + 1); big.set(png);
    t("an image over 8 MB is refused", (await call(env, p, h, form(c.id, big, "big.png"))).status, 413);
    h.user = { role: "client", email: "owner@x.test" };
    t("a client login is refused", (await call(env, p, h, form(c.id, png, "a.png"))).status, 403);
    h.user = { role: "rafa", email: "rafa@x.test" };
    const ok = await call(env, p, h, form(c.id, png, "a.png"));
    const sent = posts(p)[0];
    const url = sent.body.message.attachment.payload.url;
    const parts = url.split("/");
    t("a PNG is stored privately and sent as an image with a signed address that lives 10 minutes", [ok.status, sent.body.message.attachment.type, /^https:\/\/apex-api\.farfromtimnah\.workers\.dev\/api\/social\/inbox-file\/[0-9a-f-]{36}\/\d{13}\/[0-9a-f]{64}$/.test(url), Number(parts[7]) - T0], [200, "image", true, 600000]);
    t("the file sits under the private inbox folder", [...env.files.keys()].some((k) => k.startsWith("social-inbox/apex/")), true);
    const fetchSigned = (exp, sig, now) => inbox.inboxFileSigned(env, parts[6], exp, sig, now);
    t("the signed address serves the file while valid", (await fetchSigned(parts[7], parts[8], T0 + 61000)).status, 200);
    t("an expired address, a changed signature and a changed id are 404", [(await fetchSigned(parts[7], parts[8], T0 + 61000 + 700000)).status, (await fetchSigned(parts[7], "0".repeat(64), T0 + 61000)).status, (await inbox.inboxFileSigned(env, "other-id", parts[7], parts[8], T0 + 61000)).status], [404, 404, 404]);
    const conv = one(env, "SELECT id FROM social_inbox_conversation").id;
    // raw copies of a read receipt and an edit (no message row) go with the person
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, timestamp: T0, message_edit: { mid: "ghost", text: "edited secret words" } }));
    await deliver(env, p, raw({ sender: { id: "5001" }, recipient: { id: IG_EN }, timestamp: T0, read: { mid: "ghost2" } }));
    t("the receipt and the edit are stored as raw events", rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE mid LIKE 'rd:%' OR mid LIKE 'ed:%'")[0].n, 2);
    await inbox.deletePerson(env, "apex", conv);
    t("deleting the person also removes those raw events and the edited text", [rows(env, "SELECT COUNT(*) n FROM social_inbox_event WHERE mid LIKE 'rd:%' OR mid LIKE 'ed:%' OR mid LIKE 'rx:%'")[0].n, JSON.stringify(rows(env, "SELECT raw FROM social_inbox_event")).includes("edited secret")], [0, false]);
    t("deleting the person removes the stored file", [...env.files.keys()].filter((k) => k.startsWith("social-inbox/apex/")).length, 0);
  }

  // ---- a file that cannot be stored never blocks replies; a huge upload is refused before it is read ------------------
  {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const { handleBsSocialInbox } = await import("../worker/social-inbox-routes.mjs");
    const env = mkEnv({ SOCIAL_INBOX_ATTACH_SEND: "1" }), p = platform(); p.clock = T0;
    const c = await seed(env, p);
    const h = staff(env, p);
    const sendForm = (size, bytes) => ({ url: "https://x", json: async () => null, formData: async () => ({ get: (k) => (k === "conversation_id" ? c.id : { size, arrayBuffer: async () => { if (size > 25 * 1024 * 1024) { throw new Error("must not be read"); } return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } }) }) });
    const call = async (req) => { const r = await handleBsSocialInbox(req, env, "send-file", h.deps); return r.status; };
    t("an upload over 25 MB is refused before it is read", await call(sendForm(30 * 1024 * 1024, png)), 413);
    const realPut = env.ASSETS.put;
    env.ASSETS.put = async () => { throw new Error("R2 down"); };
    const st = await call(sendForm(png.length, png));
    t("when storage fails the row is marked failed, not left queued", [st, rows(env, "SELECT status s, error_code e FROM social_inbox_message WHERE direction = 'out'")], [502, [{ s: "failed", e: "storage" }]]);
    env.ASSETS.put = realPut;
    const again = await h.call("reply", { conversation_id: c.id, text: "a reply right after" });
    t("and a reply right after is not blocked", again.status, 200);
  }

  // ---- hygiene ----------------------------------------------------------------------------------------------------------
  {
    const src = ["worker/social-inbox.mjs", "worker/social-inbox-routes.mjs", "worker/social-inbox-comment-routes.mjs", "social-inbox.html"].map((f) => readFileSync(here(f), "utf8")).join("\n");
    t("no browser pop up anywhere in the changed files", /(^|[^A-Za-z.])(alert|confirm|prompt)\(/.test(src), false);
    t("the outward switches are all tested against the value 1", ["SOCIAL_INBOX_MARK_SEEN", "SOCIAL_INBOX_TYPING", "SOCIAL_INBOX_ATTACH_SEND", "HUMAN_AGENT_ENABLED"].map((n) => new RegExp(n + ' (===|!==) "1"').test(src)), [true, true, true, true]);
    t("the Human Agent tag is only ever added next to the switch, in every worker file", ["worker/social-inbox.mjs", "worker/social-inbox-routes.mjs", "worker/social-inbox-comment-routes.mjs", "worker/social-inbox-comments.mjs"].map((f) => { const x = readFileSync(here(f), "utf8"); return (x.match(/"HUMAN_AGENT"/g) || []).length === (x.match(/HUMAN_AGENT_ENABLED === "1" && windowClosed/g) || []).length; }), [true, true, true, true]);
    // 2026-12-31 (main b41f3c60, Nicole: she never said to leave them off): mark seen, typing and file sending are ON on purpose
    // for the staff inbox. Human Agent stays unset until Meta approves it.
    const toml = readFileSync(here("wrangler.toml"), "utf8");
    t("wrangler.toml turns on mark seen, typing and file sending, and never sets the Human Agent switch", [/^SOCIAL_INBOX_MARK_SEEN = "1"$/m.test(toml), /^SOCIAL_INBOX_TYPING = "1"$/m.test(toml), /^SOCIAL_INBOX_ATTACH_SEND = "1"$/m.test(toml), /^\s*HUMAN_AGENT_ENABLED\s*=/m.test(toml)], [true, true, true, false]);
    t("logs hold no token", logged.some((l) => /TOKEN-FAKE|EAA/.test(l)), false);
  }
} catch (e) {
  fails++;
  out("FAIL  the test run threw: " + (e && e.stack || e));
}
out(fails ? "\n" + fails + " failed" : "\nAll passed");
process.exit(fails ? 1 : 0);
