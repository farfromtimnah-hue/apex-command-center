// Apex Post Scheduler: the PROOF line for a failed YouTube upload request (phase 0 of the 413 work).
// WHO sent the 413 on 12/31/2026 is UNPROVEN: the old code wrote only "http 413". On any FAILED answer to an upload
// request this writes ONE sched_log line (event "diagnostic") so a later failure proves who refused: the HTTP status, the
// response headers that identify the sender (server, via, cf-ray, content-type, content-length, x-goog-request-id), whether
// x-guploader-uploadid was present (its VALUE is never stored: it is part of the session address), the Content-Length and
// kind of body we sent, the size R2 reports, and the first 200 characters of the answer body. Never a token, never the
// session address, never a cookie. Everything here is wrapped: nothing it does can change an outcome, put_started or timing.
import { scrub } from "./social-meta.mjs";

const cut = (v, n) => String(v === undefined || v === null ? "" : v).slice(0, n);
// URLs are cut to their host (a session address carries an upload id), then tokens are removed.
export const clean = (v, n) => scrub(cut(v, 2000).replace(/https?:\/\/([^\/\s"']+)[^\s"']*/gi, "https://$1/[path removed]")).replace(/\s+/g, " ").slice(0, n);

const HEADERS = ["server", "via", "cf-ray", "content-type", "content-length", "x-goog-request-id"];
const header = (res, name) => { try { return res && res.headers && typeof res.headers.get === "function" ? res.headers.get(name) : null; } catch (e) { return null; } };

// Takes the copy of a failed answer BEFORE anything reads it. A good answer is never cloned.
export function copyOfFailure(res) {
    try { return res && !res.ok && typeof res.clone === "function" ? res.clone() : null; }
    catch (e) { console.error("diagnostic: could not copy the answer"); return null; }
}

// What is known about the request we sent: sentLength (Content-Length header), bodyKind ("stream"), r2Size, rowBytes,
// plus where it was in the upload (where: "single put" or "chunk 2 of 2 bytes 67108864-106899162/106899163").
export async function writeProof(h, env, row, ms, info) {
    try {
        const x = info || {};
        const res = x.res || null;
        const parts = [];
        parts.push("UNPROVEN cause; proof capture");
        parts.push(x.where || "upload");
        if (x.thrown) {
            const err = x.error || {};
            parts.push("no answer: " + clean(err.name || "Error", 40) + ": " + clean(err.message || "", 120));
        } else if (res) {
            parts.push("status " + res.status + (res.statusText ? " " + clean(res.statusText, 40) : ""));
            for (const n of HEADERS) { const v = header(res, n); if (v !== null && v !== undefined) { parts.push(n + "=" + clean(v, 60)); } }
            parts.push("x-guploader-uploadid=" + (header(res, "x-guploader-uploadid") ? "present" : "absent"));
        }
        parts.push("sent content-length=" + clean(x.sentLength, 20) + " body=" + clean(x.bodyKind || "stream", 20));
        if (x.r2Size !== undefined) { parts.push("r2 size=" + x.r2Size + " row bytes=" + x.rowBytes + " diff=" + (Number(x.r2Size) - Number(x.rowBytes))); }
        let head = parts.join("; ");
        let snippet = "";
        if (!x.thrown && res) {
            if (x.noBody) { snippet = "body not captured"; }
            else if (x.copy && typeof x.copy.text === "function") {
                try { snippet = clean(await x.copy.text(), 200); } catch (e) { snippet = "body unreadable"; }
            }
        }
        const room = Math.max(0, 440 - head.length - 7);
        const line = head + (snippet ? "; body: " + snippet.slice(0, Math.min(200, room)) : "");
        await h.logRow(env, row, "diagnostic", line.slice(0, 450), null, ms, 450);
    } catch (e) { console.error("diagnostic log failed"); }
}

// Evidence only: the size R2 reports against the size the approved row says.
export async function writeSizeNote(h, env, row, ms, r2Size, rowBytes) {
    try {
        if (Number(r2Size) === Number(rowBytes)) { return; }
        await h.logRow(env, row, "diagnostic", "size differs: r2 size=" + Number(r2Size) + " row bytes=" + Number(rowBytes) + " diff=" + (Number(r2Size) - Number(rowBytes)), null, ms, 450);
    } catch (e) { console.error("diagnostic log failed"); }
}

// Closes a file body that will not be sent (so R2 does not keep it open). Never throws.
export async function closeBody(file) {
    try { if (file && file.body && typeof file.body.cancel === "function") { await file.body.cancel(); } }
    catch (e) { console.error("could not close the file"); }
}
