// The before photo list must give each picture as a PATH. Old installed apps add the Worker address in front
// themselves; a full address doubled the host and left a grey tile (found 2026-12-31).
import fs from "node:fs";
const src = fs.readFileSync(new URL("../worker/index.js", import.meta.url), "utf8");
const line = src.split("\n").find((l) => l.includes("/condition-photos/\" + r.id + \"/file\"") && l.includes("r.url ="));
let fails = 0;
const ok = (c, m) => { console.log((c ? "ok: " : "FAIL: ") + m); if (!c) fails++; };
ok(!!line, "the condition photo list sets r.url");
ok(!!line && /r\.url = "\/api\/clients\//.test(line), "r.url starts with /api/clients/ (a path, no host)");
ok(!!line && !/origin/.test(line.split("delete r.r2_key")[0]), "the address does not use the request origin");
process.exit(fails ? 1 : 0);
