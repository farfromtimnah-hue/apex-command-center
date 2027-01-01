// YouTube Disconnect: the steps it runs, each one recorded, and the deletion of scheduled YouTube videos and their files.
// ONE place for both Disconnect buttons (staff: social-stats.mjs, client: social-youtube-connect.mjs), so they cannot drift apart.
//
// What privacy.html says Disconnect does (section YouTube, "How to stop"): Apex takes its permission back at Google and deletes at once
// the channel's name and ID, the numbers, the reports, the video list, the scheduled videos, and the uploaded video files no other post uses.
// If Google cannot be reached, the data is still deleted and the revoke is tried again for 7 days.
//
// Failure rule (the universal prompt rules 15): every step says which call ran, what came back and how many rows or files; a failure is
// kept in the step list, logged (counts and plain reasons only, never a token), and shown to the person. Nothing is swallowed.

// One recorded step: { step, call, ok, count?, status?, reason? }.
export function recordStep(steps, step, call, ok, more) {
    const row = Object.assign({ step: step, call: call, ok: ok }, more || {});
    steps.push(row);
    if (!ok) { console.log("youtube disconnect step failed: " + step + " (" + call + ")" + (row.reason ? ": " + row.reason : "") + (row.count !== undefined ? " count " + row.count : "")); }
    return row;
}

// A plain reason out of an error: its name and a short clean message, never more.
export function reasonOf(e) {
    const name = String((e && e.name) || "Error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40);
    const msg = String((e && e.message) || "").replace(/[^A-Za-z0-9 _.:,'()-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    return (name + (msg ? ": " + msg : "")).slice(0, 160);
}

// Runs one step. fn returns { count, note? }; a throw is recorded as a failed step. Returns the recorded row.
export async function runStep(steps, step, call, fn) {
    try {
        const r = (await fn()) || {};
        return recordStep(steps, step, call, true, { count: r.count, note: r.note });
    } catch (e) {
        return recordStep(steps, step, call, false, { reason: reasonOf(e) });
    }
}

const written = (res) => Number(res && res.meta && res.meta.changes) || 0;

// Every scheduled item of this business on this YouTube channel goes (a waiting, approved or failed item alike: no token is left, so none
// can post), with its log rows and YouTube settings row, its empty group, and the uploaded files that no other item of the business uses.
// Returns { ok, scheduled, files }; every step is in `steps`. A failed step stops the rest (nothing is half hidden): the person presses
// Disconnect again and the same function continues, because each delete only takes what is still there.
export async function eraseScheduledYoutube(env, business, connectionId, steps) {
    const out = { ok: false, scheduled: 0, files: 0 };
    const own = "social-media/" + business + "/";
    let items = [];
    const listed = await runStep(steps, "list_scheduled", "D1 select of the scheduled items of this channel", async () => {
        items = (await env.DB.prepare("SELECT id, group_id, media_ids FROM sched_item WHERE business_id = ? AND connection_id = ? LIMIT 2000").bind(business, connectionId).all()).results || [];
        return { count: items.length };
    });
    if (!listed.ok) { return out; }
    const media = new Set(), groups = new Set();
    let unreadable = 0;
    for (const it of items) {
        if (it.group_id) { groups.add(it.group_id); }
        try {
            const list = JSON.parse(it.media_ids || "[]");
            if (Array.isArray(list)) { list.filter((x) => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x)).forEach((x) => media.add(x)); }
        } catch (e) {
            // One unreadable list must not block the whole Disconnect: it is recorded (shown, logged) and the rest goes on.
            unreadable++;
        }
    }
    if (unreadable) { recordStep(steps, "read_file_list", "read the list of files of the scheduled items", false, { count: unreadable, reason: unreadable + " scheduled item(s) had an unreadable file list; their files were not deleted" }); }
    // Files go FIRST, while the items still list them, so a failed file delete can be tried again by pressing Disconnect again.
    // An uploaded file goes only when no post of this business on ANOTHER channel uses it. The key must be under the business's own folder.
    let deleted = 0, failed = 0, firstReason = "";
    for (const m of media) {
        try {
            const used = await env.DB.prepare("SELECT id FROM sched_item WHERE business_id = ? AND connection_id <> ? AND media_ids LIKE ? LIMIT 1").bind(business, connectionId, '%"' + m + '"%').first();
            if (used) { continue; }
            const file = await env.DB.prepare("SELECT id, r2_key FROM social_media WHERE id = ? AND business_id = ?").bind(m, business).first();
            if (!file) { continue; }
            if (String(file.r2_key || "").indexOf(own) !== 0) { throw new Error("a file key is outside this business's folder"); }
            if (!env.ASSETS || typeof env.ASSETS.delete !== "function") { throw new Error("the file storage is not connected"); }
            await env.ASSETS.delete(file.r2_key);
            await env.DB.prepare("DELETE FROM social_media WHERE id = ? AND business_id = ?").bind(file.id, business).run();
            deleted++;
        } catch (e) { failed++; if (!firstReason) { firstReason = reasonOf(e); } }
    }
    recordStep(steps, "delete_files", "R2 delete of the uploaded video files no other post uses, then the D1 file row", failed === 0, failed ? { count: deleted, reason: failed + " file(s) not deleted, first reason: " + firstReason } : { count: deleted });
    out.files = deleted;
    if (failed !== 0) { return out; }
    const ids = items.map((it) => it.id);
    const gone = await runStep(steps, "delete_scheduled", "D1 delete of the scheduled items, their log rows and their YouTube settings rows", async () => {
        let n = 0;
        for (let i = 0; i < ids.length; i += 50) {
            const part = ids.slice(i, i + 50), mark = part.map(() => "?").join(",");
            const done = await env.DB.batch([
                env.DB.prepare("DELETE FROM sched_log WHERE business_id = ? AND item_id IN (" + mark + ")").bind(business, ...part),
                env.DB.prepare("DELETE FROM sched_youtube_post WHERE business_id = ? AND item_id IN (" + mark + ")").bind(business, ...part),
                env.DB.prepare("DELETE FROM sched_item WHERE business_id = ? AND connection_id = ? AND id IN (" + mark + ")").bind(business, connectionId, ...part)
            ]);
            n += done.reduce((a, r) => a + written(r), 0);
        }
        return { count: n };
    });
    if (!gone.ok) { return out; }
    out.scheduled = items.length;
    if (items.length >= 2000) { recordStep(steps, "scheduled_limit", "D1 select of the scheduled items (2000 at a time)", false, { count: items.length, reason: "2000 items were deleted and more may remain" }); return out; }
    const emptied = await runStep(steps, "delete_groups", "D1 delete of the emptied post groups", async () => {
        let n = 0;
        for (const g of groups) {
            const res = await env.DB.prepare("DELETE FROM sched_group WHERE id = ? AND business_id = ? AND NOT EXISTS (SELECT 1 FROM sched_item WHERE business_id = ? AND group_id = ?)").bind(g, business, business, g).run();
            n += written(res);
        }
        return { count: n };
    });
    if (!emptied.ok) { return out; }
    out.ok = true;
    return out;
}

// The two-language sentence shown when a step failed (the steps themselves ride along in the answer).
export function failureText(steps, revoked) {
    // The LAST failed step is the one that stopped Disconnect (an earlier failed step, such as an unconfirmed revoke, did not stop it).
    const bad = steps.filter((s) => !s.ok).pop();
    const what = bad ? bad.call + (bad.status !== undefined ? " (HTTP " + bad.status + ")" : "") + (bad.reason ? ": " + bad.reason : "") : "an unknown step";
    const google = revoked ? " Apex's permission was taken back at Google." : " Google has not confirmed that Apex's permission was taken back.";
    const googlePt = revoked ? " A permissão do Apex foi retirada no Google." : " O Google não confirmou a retirada da permissão do Apex.";
    return {
        en: "Disconnect stopped and did not finish. The step that failed: " + what + "." + google + " Press Disconnect again to continue; what was already deleted stays deleted.",
        pt: "A desconexão parou e não terminou. O passo que falhou: " + what + "." + googlePt + " Toque em Desconectar de novo para continuar; o que já foi apagado continua apagado."
    };
}
