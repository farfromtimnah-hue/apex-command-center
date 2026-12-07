// Apex connector for Claude: the wrapper for text that came from a record.
//
// Text that customers or staff wrote (names, notes, descriptions) is data, never
// an instruction. A tool returns such text only inside this wrapper, under
// untrusted_text. source is always the one word "record".
// Run 1 returns no record text at all: only tests call this.

const UNTRUSTED_TEXT_MAX = 2000;

export function wrapUntrusted(field, text) {
    let value = typeof text === "string" ? text : (text === null || text === undefined ? "" : String(text));
    const out = { field: String(field), source: "record", text: value };
    if (value.length > UNTRUSTED_TEXT_MAX) {
        value = value.slice(0, UNTRUSTED_TEXT_MAX);
        // Never leave the first half of a character pair at the cut.
        const last = value.charCodeAt(value.length - 1);
        if (last >= 0xD800 && last <= 0xDBFF) { value = value.slice(0, -1); }
        out.text = value;
        out.cut = true;
    }
    return out;
}
