// Apex Post Scheduler: the pure state machine and helpers. No fetch of its own and no D1:
// every Meta call goes through worker/social-meta.mjs (Phase 0, imported, never edited).
// A post goes out only when a person scheduled it. Nothing here can set status "scheduled".

export const STATUSES = ["draft", "scheduled", "preparing", "publishing", "published", "retry", "failed", "unknown", "held", "canceled"];
export const FORMATS = ["fb_post", "fb_photo", "fb_reel", "ig_image", "ig_carousel", "ig_reel", "ig_story", "yt_short"];
export const FORMAT_NETWORK = { fb_post: "facebook", fb_photo: "facebook", fb_reel: "facebook", ig_image: "instagram", ig_carousel: "instagram", ig_reel: "instagram", ig_story: "instagram", yt_short: "youtube" };
export const YT_FORMAT = "yt_short";
// The owner's answer to YouTube's "Is this video made for kids?": 1 = Yes, 0 = No, null = NOT ANSWERED. There is no default: an
// unanswered video is never scheduled and never uploaded (2027-01-02). Anything that is not exactly 1, 0, true or false is "not answered".
export function kidsAnswerOf(v) { return v === 1 || v === true ? 1 : v === 0 || v === false ? 0 : null; }
export const YT_PRIVACY = ["unlisted", "private", "public"];   // unlisted first: it is the safe default for a first test
export const ZONE = "America/New_York";

export const MIN_LEAD_MS = 10 * 60000;            // a person must schedule at least 10 minutes ahead
export const CONTAINER_LEAD_MS = 10 * 60000;      // Instagram containers and Facebook reel uploads start this long before the time
export const RETRY_WAITS_MIN = [5, 15, 60];       // minutes to wait after the 1st, 2nd and 3rd failure
export const MAX_RETRIES = 3;                     // up to 3 retries after the first try
export const RETRY_CAP_MS = 2 * 3600000;          // never later than 2 hours after the slot, then failed
export const STALL_ALERT_MS = 15 * 60000;         // still scheduled this long after its time raises one alert
export const LOCK_MS = 5 * 60000;
export const YT_LOCK_MS = 25 * 60000;            // a video upload can take longer than 5 minutes; the lock must outlive it
export const DAILY_CAP_DEFAULT = 10;
export const DAILY_CAP_MAX = 25;
export const MAX_ITEMS_PER_TICK = 3;
export const MAX_OUTSIDE_REQUESTS_PER_TICK = 40;  // the free plan allows 50

// Limits that were NOT confirmed on a current official page (UNVERIFIED, none read on 2026-12-29).
// Each is kept here so a later builder can check and change it in one place.
export const LIMITS = {
    igCaptionMax: 2200,           // UNVERIFIED https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/content-publishing
    igHashtagMax: 30,             // UNVERIFIED same page
    fbMessageMax: 63206,          // UNVERIFIED https://developers.facebook.com/docs/graph-api/reference/page/feed
    igCarouselMin: 2, igCarouselMax: 20,   // brief: up to 20 items
    igDailyApiPosts: 100,         // UNVERIFIED (50 or 100): content_publishing_limit is read and the lower daily cap is used
    fbDailyApiPosts: 30,          // from the brief (rolling 24 hours)
    ytTitleMax: 100,              // YouTube Data API: snippet.title, 100 characters
    ytDescriptionMaxBytes: 5000,  // YouTube Data API: snippet.description, 5,000 bytes (read 2026-12-30, brief)
    ytMaxBytes: 300 * 1024 * 1024, // the largest file Apex stores (MEDIA_LIMITS.videoMaxBytes); YouTube itself takes far more
    ytDailyUploads: 100           // videos.insert bucket, about 100 a day for the default quota (the docs disagree on units; Apex counts calls)
};

const NETWORK_OF = FORMAT_NETWORK;
const DIRECT = ["fb_post", "fb_photo", "yt_short"];   // no container step: one publish step at the time

// ---- text ---------------------------------------------------------------------------------------------
// Control characters and bidi overrides out (zero width joiners stay: emoji need them). Line breaks stay.
export function cleanCaption(text) {
    if (typeof text !== "string") { return ""; }
    return text.replace(/\r\n?/g, "\n")
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B\u200E\u200F\u202A-\u202E\u2060\u2066-\u2069\u061C\uFEFF]/g, "")
        .trim();
}

// A YouTube title is one line. YouTube refuses the characters < and > in a title or a description.
export function cleanTitle(text) { return cleanCaption(typeof text === "string" ? text : "").replace(/\n+/g, " ").trim(); }
export const hasAngle = (text) => /[<>]/.test(String(text || ""));
export const utf8Bytes = (text) => new TextEncoder().encode(String(text || "")).length;

export function parseIdList(text) {
    try { const v = JSON.parse(text || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch (e) { return []; }
}
// The media rows in the order the item lists them.
export function orderMedia(item, rows) {
    const by = new Map((rows || []).map((r) => [r.id, r]));
    return parseIdList(item.media_ids).map((id) => by.get(id)).filter(Boolean);
}

// ---- Eastern time ----------------------------------------------------------------------------------------
const FMT = new Intl.DateTimeFormat("en-US", { timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
function easternParts(ms) {
    const g = {};
    for (const p of FMT.formatToParts(new Date(ms))) { g[p.type] = p.value; }
    return { y: g.year, mo: g.month, d: g.day, h: g.hour === "24" ? "00" : g.hour, mi: g.minute };
}
export function easternText(ms) { const p = easternParts(ms); return p.y + "-" + p.mo + "-" + p.d + " " + p.h + ":" + p.mi; }

// "YYYY-MM-DD HH:MM" (24 hour, Eastern) to UTC ms. A time that does not exist (spring forward) is refused.
// A time that happens twice (fall back) uses the first one.
export function easternToUtc(text, zone) {
    const bad = (reason) => ({ ok: false, reason });
    if ((zone || ZONE) !== ZONE || typeof text !== "string") { return bad("invalid"); }
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(text);
    if (!m) { return bad("invalid"); }
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) { return bad("invalid"); }
    const base = Date.UTC(y, mo - 1, d, h, mi);
    const check = new Date(base);
    if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) { return bad("invalid"); }
    const want = m[1] + "-" + m[2] + "-" + m[3] + " " + m[4] + ":" + m[5];
    const hits = [4, 5].map((off) => base + off * 3600000).filter((c) => easternText(c) === want).sort((a, b) => a - b);
    if (!hits.length) { return bad("nonexistent"); }
    return { ok: true, ms: hits[0], local: want };
}
// 12 hour display, written by hand (no locale space characters).
export function formatEastern12(ms) {
    const p = easternParts(ms);
    const h = Number(p.h);
    return (h % 12 === 0 ? 12 : h % 12) + ":" + p.mi + " " + (h < 12 ? "AM" : "PM");
}
export function checkLeadTime(ms, now) {
    if (typeof ms !== "number" || !Number.isFinite(ms) || typeof now !== "number") { return { ok: false, reason: "invalid" }; }
    if (ms <= now) { return { ok: false, reason: "past" }; }
    if (ms < now + MIN_LEAD_MS) { return { ok: false, reason: "too_soon" }; }
    return { ok: true };
}

// ---- approval --------------------------------------------------------------------------------------------
export async function sha256Hex(text) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
// SHA-256 of connection, format, caption, the ordered file fingerprints and the time.
// A YouTube post also locks its title, privacy and AI mark: changing one after approval needs a new approval.
export async function approvalHash(item, mediaRows) {
    const shas = (mediaRows || []).map((r) => String(r.sha256 || ""));
    const base = [String(item.connection_id), String(item.format), cleanCaption(item.caption), shas, Number(item.scheduled_for_ms)];
    // The cover frame of an Instagram reel. Added only when set, so every post approved before it existed keeps its hash.
    if (Number(item.cover_ms) > 0) { base.push("cover", Number(item.cover_ms)); }
    if (item.format === YT_FORMAT) { base.push(cleanTitle(item.yt_title), String(item.yt_privacy || ""), item.yt_synthetic ? 1 : 0); }
    // The "made for kids" answer is locked too, but ONLY once it exists: a video approved before the question was asked keeps its old hash,
    // and is then held by the publisher with a clear message until a person answers and approves again (never uploaded with a guess).
    if (item.format === YT_FORMAT && kidsAnswerOf(item.yt_made_for_kids) !== null) { base.push("made_for_kids", kidsAnswerOf(item.yt_made_for_kids)); }
    return await sha256Hex(JSON.stringify(base));
}
const NOT_PEOPLE = /^(assistant|claude|mcp|connector|bot|system|api|auto|automation|unknown|service|agent|cron|worker)([._+\-].*)?$/i;
// A human approver is an email address of a person. The tick also checks it against the staff users.
export function isHumanApprover(text) {
    if (typeof text !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) { return false; }
    return !NOT_PEOPLE.test(text.split("@")[0]);
}

// ---- validation --------------------------------------------------------------------------------------------
const E = (code, pt, en) => ({ code, pt, en });
export function validateItem(item, mediaRows, conn) {
    const errors = [];
    const format = item && item.format;
    if (!FORMATS.includes(format)) { return { ok: false, errors: [E("bad_format", "Formato inválido.", "Unknown format.")] }; }
    if (!conn) { errors.push(E("no_account", "Escolha uma conta.", "Choose an account.")); }
    if (conn && conn.network === "facebook" && format === "ig_carousel") { errors.push(E("fb_carousel_unavailable", "Carrossel ainda não está disponível para o Facebook.", "Carousels are not available yet for Facebook.")); }
    else if (conn && NETWORK_OF[format] !== conn.network) { errors.push(E("format_network", "Este formato não serve para esta conta.", "This format does not fit this account.")); }
    const media = mediaRows || [];
    const caption = cleanCaption(item.caption);
    const net = NETWORK_OF[format];
    if (format === YT_FORMAT) {
        const title = cleanTitle(item.yt_title);
        if (!title) { errors.push(E("title_missing", "Escreva o título do YouTube.", "Write the YouTube title.")); }
        else if (Array.from(title).length > LIMITS.ytTitleMax) { errors.push(E("title_long", "O título do YouTube passa de " + LIMITS.ytTitleMax + " caracteres.", "The YouTube title is over " + LIMITS.ytTitleMax + " characters.")); }
        if (hasAngle(title) || hasAngle(caption)) { errors.push(E("yt_angle", "O YouTube não aceita os sinais < e > no título ou na descrição.", "YouTube does not accept the signs < and > in the title or description.")); }
        if (utf8Bytes(caption) > LIMITS.ytDescriptionMaxBytes) { errors.push(E("caption_long", "A descrição passa do limite do YouTube (" + LIMITS.ytDescriptionMaxBytes + " bytes).", "The description is over YouTube's limit (" + LIMITS.ytDescriptionMaxBytes + " bytes).")); }
        if (!YT_PRIVACY.includes(item.yt_privacy)) { errors.push(E("yt_privacy", "Escolha quem pode ver o vídeo.", "Choose who can see the video.")); }
        if (item.yt_synthetic !== 0 && item.yt_synthetic !== 1 && item.yt_synthetic !== true && item.yt_synthetic !== false) { errors.push(E("yt_synthetic", "Diga se o vídeo tem pessoas ou cenas feitas por IA.", "Say whether the video has AI generated people or scenes.")); }
    } else if (net === "instagram") {
        if (Array.from(caption).length > LIMITS.igCaptionMax) { errors.push(E("caption_long", "A legenda passa do limite do Instagram (" + LIMITS.igCaptionMax + ").", "The caption is over Instagram's limit (" + LIMITS.igCaptionMax + ").")); }
        if ((caption.match(/#[\p{L}\p{N}_]+/gu) || []).length > LIMITS.igHashtagMax) { errors.push(E("hashtags", "Mais de " + LIMITS.igHashtagMax + " hashtags.", "More than " + LIMITS.igHashtagMax + " hashtags.")); }
    } else if (Array.from(caption).length > LIMITS.fbMessageMax) { errors.push(E("caption_long", "O texto é longo demais.", "The text is too long.")); }
    const kinds = media.map((r) => r.kind);
    const need = (n, kind, pt, en) => { if (media.length !== n || (kind && !kinds.every((k) => k === kind))) { errors.push(E("media_count", pt, en)); } };
    if (format === "ig_image") { need(1, "image", "Escolha 1 foto.", "Choose 1 picture."); }
    else if (format === "ig_reel") { need(1, "video", "Escolha 1 vídeo.", "Choose 1 video."); }
    else if (format === "ig_story") { need(1, null, "Escolha 1 foto ou 1 vídeo.", "Choose 1 picture or 1 video."); }
    else if (format === "ig_carousel" && !(conn && conn.network === "facebook")) { if (media.length < LIMITS.igCarouselMin || media.length > LIMITS.igCarouselMax) { errors.push(E("media_count", "O carrossel precisa de 2 a 20 arquivos.", "A carousel needs 2 to 20 files.")); } }
    else if (format === "fb_post") { if (media.length) { errors.push(E("media_count", "A publicação de texto não leva arquivos.", "A text post takes no files.")); } if (!caption) { errors.push(E("caption_empty", "Escreva o texto.", "Write the text.")); } }
    else if (format === "fb_photo") { need(1, "image", "Escolha 1 foto.", "Choose 1 picture."); }
    else if (format === "fb_reel") { need(1, "video", "Escolha 1 vídeo.", "Choose 1 video."); }
    else if (format === YT_FORMAT) { need(1, "video", "Escolha 1 vídeo.", "Choose 1 video."); }
    const ids = parseIdList(item.media_ids);
    if (ids.length !== media.length) { errors.push(E("media_missing", "Um arquivo não foi encontrado.", "A file was not found.")); }
    for (const r of media) {
        if (r.check_state !== "ok") { errors.push(E("media_not_ready", "Um arquivo ainda não está pronto.", "A file is not ready yet.")); break; }
    }
    if (conn && media.some((r) => r.business_id !== conn.business_id)) { errors.push(E("media_business", "Um arquivo não é desta empresa.", "A file belongs to another business.")); }
    // Last on purpose: every other refusal keeps its place, and this one names the video, the field and what to do.
    if (format === YT_FORMAT && kidsAnswerOf(item.yt_made_for_kids) === null) {
        const nm = Array.from(cleanTitle(item.yt_title)).slice(0, 40).join("");
        errors.push(E("yt_made_for_kids", "O vídeo \"" + nm + "\" precisa da resposta de \"Feito para crianças\": escolha Sim ou Não no post e agende de novo.", "The video \"" + nm + "\" needs an answer to \"Made for kids\": choose Yes or No in the post, then schedule it again."));
    }
    return { ok: errors.length === 0, errors };
}

// ---- the next step -----------------------------------------------------------------------------------------
export function nextStep(item, now) {
    const slot = Number(item.scheduled_for_ms);
    const direct = DIRECT.includes(item.format);
    const container = item.container_id || "";
    switch (item.status) {
    case "scheduled":
        if (now > slot + RETRY_CAP_MS) { return "give_up"; }   // switch was off, or the cron was down: never post days late
        if (direct) { return now >= slot ? "publish" : "wait"; }
        return now >= slot - CONTAINER_LEAD_MS ? "prepare" : "wait";
    case "preparing":
        if (now > slot + RETRY_CAP_MS) { return "give_up"; }
        return container && !container.startsWith("kids:") ? "poll" : "prepare";
    case "retry":
        if (now > slot + RETRY_CAP_MS) { return "give_up"; }
        if (now < Number(item.next_attempt_at || 0)) { return "wait"; }
        if (direct) { return "publish"; }
        return container && !container.startsWith("kids:") ? "poll" : "prepare";
    case "publishing":
        return Number(item.lock_until || 0) < now ? "unknown_lock" : "none";
    default:
        return "none";
    }
}

// item.attempts counts the tries made so far including the one that just failed.
export function failurePlan(item, now) {
    const n = Number(item.attempts) || 1;
    if (n > MAX_RETRIES) { return { status: "failed", reason: "too_many_tries" }; }
    const next = now + RETRY_WAITS_MIN[n - 1] * 60000;
    if (next > Number(item.scheduled_for_ms) + RETRY_CAP_MS) { return { status: "failed", reason: "too_late" }; }
    return { status: "retry", next_attempt_at: next };
}

// Plain reasons, Portuguese then English, for the "Needs you" bar and the alerts.
export const REASONS = {
    approval_mismatch: ["Algo mudou depois da aprovação. Aprove de novo.", "Something changed after approval. Approve again."],
    approver: ["Não há uma pessoa que aprovou este post.", "No person approved this post."],
    needs_reconnect: ["A conta precisa ser conectada de novo.", "The account needs to be connected again."],
    missing_scope: ["Falta uma permissão da conta para postar.", "The account is missing a permission to post."],
    not_connected: ["A conta não está conectada para postar.", "The account is not connected for posting."],
    posting_off: ["A postagem está desligada para esta conta.", "Posting is switched off for this account."],
    daily_cap: ["A conta chegou ao limite de posts por dia.", "The account reached its daily post limit."],
    daily_limit: ["A conta chegou ao limite diário da plataforma.", "The account reached the platform's daily limit."],
    unknown_outcome: ["O Apex não sabe se saiu. Confira a conta.", "Apex cannot tell if this went out. Check the account."],
    rate_limited: ["A plataforma pediu para esperar e as tentativas acabaram.", "The platform asked to wait and the tries ran out."],
    container_error: ["A plataforma não aceitou o arquivo.", "The platform did not accept the file."],
    container_expired: ["O arquivo preparado venceu.", "The prepared file expired."],
    blocked_by_meta: ["A Meta bloqueou esta conta.", "Meta blocked this account."],
    too_late: ["Passou de 2 horas depois do horário.", "More than 2 hours past the time."],
    too_many_tries: ["As tentativas acabaram.", "The tries ran out."],
    invalid: ["O post não passou na conferência.", "The post did not pass the check."],
    lock_expired: ["O envio foi interrompido. O Apex não sabe se saiu.", "The send was interrupted. Apex cannot tell if it went out."],
    stalled: ["Passou do horário e ainda não saiu.", "Past its time and not out yet."],
    needs_upload_permission: ["Falta a permissão para enviar vídeos ao YouTube. Reconecte o YouTube para permitir a postagem.", "The permission to upload videos to YouTube is missing. Reconnect YouTube to allow posting."],
    quota_used: ["O YouTube chegou ao limite de envios de hoje. Agende de novo amanhã.", "YouTube's upload limit for today is used. Schedule it again tomorrow."],
    video_too_large: ["O vídeo é grande demais para o envio.", "The video is too large to upload."],
    media_size_mismatch: ["O arquivo guardado não tem o tamanho do arquivo aprovado. Envie e aprove o vídeo de novo.", "The stored file is not the size of the approved file. Upload and approve the video again."],
    title_missing: ["Falta o título do YouTube.", "The YouTube title is missing."],
    made_for_kids_missing: ["Falta a resposta de \"Feito para crianças\" neste vídeo do YouTube. Abra o post, escolha Sim ou Não e aprove de novo.", "The \"Made for kids\" answer is missing on this YouTube video. Open the post, choose Yes or No, and approve it again."],
    youtube_rejected: ["O YouTube não aceitou o vídeo.", "YouTube did not accept the video."],
    youtube_not_set_up: ["O YouTube ainda não está configurado para postar. Falta o projeto no Google.", "YouTube is not set up for posting yet. The Google project is still missing."],
    media_missing: ["O arquivo do vídeo não foi encontrado.", "The video file was not found."],
    other: ["Algo deu errado.", "Something went wrong."]
};
export function reasonOf(code) {
    const c = String(code || "");
    if (REASONS[c]) { return { code: c, pt: REASONS[c][0], en: REASONS[c][1] }; }
    if (/^meta_\d+$/.test(c)) { return { code: c, pt: "A Meta recusou o post (código " + c.slice(5) + ").", en: "Meta refused the post (code " + c.slice(5) + ")." }; }
    return { code: c || "other", pt: REASONS.other[0], en: REASONS.other[1] };
}
