// Apex Social Inbox: what an inbound item IS, in plain words, from the data Meta already sends.
// Pure functions, no database, no network. Message text is DATA: it is looked at only to tell
// whether it is an emoji, and it is never copied into a phone alert.
//
// Kinds: text, emoji, story_reply, story_reaction, story_mention, share, media (photo, video, voice,
// file), sticker, like, unsupported, deleted, reaction, attachment.

export const KIND_MARK = /^\[k:([a-z_]{1,24})(?:\|([^\]]{1,90}))?\]$/u;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200d\ufe0f\u20e3\s]+$/u;
const HAS_PICTO = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const MAX_EMOJI_CODEPOINTS = 16;

export function isEmojiOnly(text) {
    if (typeof text !== "string") { return false; }
    const t = text.trim();
    return t.length > 0 && t.length <= 64 && EMOJI_ONLY.test(t) && HAS_PICTO.test(t);
}

// The emoji of an emoji-only text, at most a few, never anything else.
export function emojiOf(text) {
    if (!isEmojiOnly(text)) { return ""; }
    return Array.from(text.replace(/\s+/g, "")).slice(0, MAX_EMOJI_CODEPOINTS).join("");
}

// A caption or title start: one line, capped. Used in rows only, never in an alert.
export function titleStart(text, cap) {
    if (typeof text !== "string") { return ""; }
    return Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, cap || 60).join("");
}

export function hostOf(url) {
    try { const h = new URL(String(url)).hostname.toLowerCase(); return /^[a-z0-9.\-]{1,100}$/.test(h) ? h : ""; } catch (e) { return ""; }
}

const SHARE_TYPES = ["share", "ig_post", "ig_reel", "reel", "post"];
const MEDIA_WORD = { image: "photo", video: "video", audio: "voice", file: "file" };
const MEDIA_ORDER = ["photo", "video", "voice", "file"];

// msg: Meta's message object. atts: the cleaned attachment list (type, optional title). text: the stored text.
// Returns { kind, detail } where detail is an emoji, a list of media words or a short title, or "".
export function describeItem(msg, atts, text) {
    const m = msg && typeof msg === "object" ? msg : {};
    const list = Array.isArray(atts) ? atts.filter((a) => a && typeof a.type === "string" && a.type !== "context") : [];
    const types = list.map((a) => a.type);
    if (m.is_deleted === true) { return { kind: "deleted", detail: "" }; }
    if (types.includes("story_mention")) { return { kind: "story_mention", detail: "" }; }
    const inStory = !!(m.reply_to && typeof m.reply_to === "object" && m.reply_to.story);
    if (inStory) {
        const e = emojiOf(text);
        return e ? { kind: "story_reaction", detail: e } : { kind: "story_reply", detail: "" };
    }
    const share = list.find((a) => SHARE_TYPES.includes(a.type));
    if (share) { return { kind: "share", detail: (share.type === "ig_reel" || share.type === "reel" ? "reel|" : "post|") + titleStart(share.title, 60).replace(/[\[\]]/g, "") }; }
    if (types.includes("like_heart")) { return { kind: "like", detail: "" }; }
    if (list.some((a) => a.sticker === true)) { return { kind: "sticker", detail: "" }; }
    if (!text && list.length && list.every((a) => a.type === "unsupported_type")) { return { kind: "unsupported", detail: "" }; }
    if (m.is_unsupported === true && !text && !list.length) { return { kind: "unsupported", detail: "" }; }
    const words = MEDIA_ORDER.filter((w) => list.some((a) => MEDIA_WORD[a.type] === w));
    if (words.length) { return { kind: "media", detail: words.join(",") }; }
    if (list.length && !text) { return { kind: "attachment", detail: "" }; }
    if (text && isEmojiOnly(text)) { return { kind: "emoji", detail: emojiOf(text) }; }
    return { kind: "text", detail: "" };
}

// ---- the words, in both languages ------------------------------------------------------------
const MEDIA_EN = { photo: "a photo", video: "a video", voice: "a voice message", file: "a file" };
const MEDIA_PT = { photo: "uma foto", video: "um vídeo", voice: "uma mensagem de voz", file: "um arquivo" };
function joinList(items, and) {
    if (items.length <= 1) { return items.join(""); }
    return items.slice(0, -1).join(", ") + " " + and + " " + items[items.length - 1];
}

// The verb phrase without a name and without an account: "replied to your story".
// withDetail false leaves the emoji out (used by phone alerts for anything but a story reaction).
export function phrase(kind, detail, lang, withDetail) {
    const pt = lang === "pt";
    const d = String(detail || "");
    switch (kind) {
    case "text": return pt ? "enviou uma mensagem" : "sent a message";
    case "emoji": return pt ? "enviou um emoji" + (withDetail && d ? " " + d : "") : "sent an emoji" + (withDetail && d ? " " + d : "");
    case "story_reply": return pt ? "respondeu ao seu story" : "replied to your story";
    case "story_reaction": return pt ? "reagiu ao seu story" + (d ? " com " + d : "") : "reacted to your story" + (d ? " with " + d : "");
    case "story_mention": return pt ? "mencionou você em um story" : "mentioned you in a story";
    case "share": return d.indexOf("reel|") === 0 ? (pt ? "compartilhou um reel com você" : "shared a reel with you") : (pt ? "compartilhou uma publicação com você" : "shared a post with you");
    case "media": {
        const parts = d.split(",").filter((w) => MEDIA_EN[w]);
        if (!parts.length) { return pt ? "enviou um anexo" : "sent an attachment"; }
        return pt ? "enviou " + joinList(parts.map((w) => MEDIA_PT[w]), "e") : "sent " + joinList(parts.map((w) => MEDIA_EN[w]), "and");
    }
    case "sticker": return pt ? "enviou uma figurinha" : "sent a sticker";
    case "like": return pt ? "enviou uma curtida" : "sent a like";
    case "unsupported": return pt ? "enviou um item que o Instagram não enviou" : "sent an item that Instagram did not send";
    case "deleted": return pt ? "apagou uma mensagem" : "deleted a message";
    case "reaction": return pt ? "reagiu" + (d ? " " + d : "") + " à sua mensagem" : "reacted" + (d ? " " + d : "") + " to your message";
    case "attachment": return pt ? "enviou um anexo" : "sent an attachment";
    default: return pt ? "enviou uma mensagem" : "sent a message";
    }
}

// The line a list row or a thread header shows for a non text item, from a stored marker.
export function markerOf(d) {
    if (!d || d.kind === "text") { return ""; }
    return "[k:" + d.kind + (d.detail ? "|" + d.detail : "") + "]";
}
export function parseMarker(preview) {
    const m = typeof preview === "string" ? KIND_MARK.exec(preview) : null;
    return m ? { kind: m[1], detail: m[2] || "" } : null;
}
// Capital first letter, no name: "Replied to your story."
function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
export function rowSentence(kind, detail, lang) { return cap(phrase(kind, detail, lang, true)); }

// The phone alert. who is a cleaned name, handle or id label. label is the account ("Instagram PT").
// The body holds a name, a sentence and an account. It never holds message, comment or caption text.
// The only free character data allowed is the emoji of a story reaction (validated as emoji only).
export function pushBody(lang, who, kind, detail, label) {
    // Only these details may reach a lock screen: the media words, "post" or "reel" for a share (never its title),
    // and the emoji of a story reaction. A plain message, a story reply and an emoji DM carry no words of the person.
    let d = "";
    if (kind === "media") { d = String(detail || ""); }
    else if (kind === "share") { d = String(detail || "").split("|")[0] + "|"; }
    else if (kind === "story_reaction" || kind === "reaction") { d = String(detail || ""); }
    const one = (l) => who + " " + phrase(kind, d, l, kind === "story_reaction" || kind === "reaction") + (l === "pt" ? " no " : " on ") + label + ".";
    if (lang === "pt") { return one("pt"); }
    if (lang === "en") { return one("en"); }
    return one("pt") + " / " + one("en");
}
