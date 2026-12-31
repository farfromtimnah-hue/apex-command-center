// A client field with two numbers must send to ONE number, never the two glued together (found 2026-12-31).
import fs from "node:fs";
let fails = 0;
const ok = (c, m) => { if (!c) { console.log("FAIL: " + m); fails++; } else { console.log("ok: " + m); } };
const src = fs.readFileSync(new URL("../client.html", import.meta.url), "utf8");
const m = src.match(/function apexPickOneNumber\(raw\) \{[\s\S]*?\n    \}\n/);
ok(!!m, "apexPickOneNumber exists in client.html");
const pick = new Function(m[0] + "; return apexPickOneNumber;")();
const dig = (v) => String(v).replace(/\D/g, "");
ok(dig(pick("(401) 555-0101 / (401) 555-0102")) === "4015550101", "slash: first number only");
ok(dig(pick("+55 11 98765-4321, +1 401 555 0102")) === "5511987654321", "comma: first number only");
ok(dig(pick("+55 11 98765-4321 +1 401 555 0102")) === "5511987654321", "two + numbers with spaces: first only");
ok(dig(pick("4015550101 e 4015550102")) === "4015550101", "word e: first only");
ok(dig(pick("(401) 555-0101")) === "4015550101", "single number unchanged");
ok(pick("") === "", "empty stays empty");
ok(/apexDialDigits\(apexPickOneNumber\(\(clientData/.test(src) && (src.match(/apexDialDigits\(apexPickOneNumber\(/g) || []).length === 2, "both app link and login link use it");
process.exit(fails ? 1 : 0);
