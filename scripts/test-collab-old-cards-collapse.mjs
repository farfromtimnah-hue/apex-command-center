// Old collab request cards fold to one line and open again; nothing is removed (Nicole, 2027-01-01: "don't hide things").
//   node scripts/test-collab-old-cards-collapse.mjs
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../social-inbox.html", import.meta.url), "utf8");
let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };
t("a collapsed old card hides only the picture box, the words and the Show all button, and only while collapsed", /\.collab-card\.is-collapsed > \.collab-mediabox, \.collab-card\.is-collapsed > \.collab-caption, \.collab-card\.is-collapsed > \.collab-more \{ display: none; \}/.test(html));
t("no rule hides an old card's picture or words for good", !/\.collab-card\.is-old[^{]*\{[^}]*display: none/.test(html));
t("every card has a button that opens and closes it", /btn\("", "sc-link collab-toggle"/.test(html) && /collab\.expanded\[inv\.id\] = !collab\.expanded\[inv\.id\]/.test(html));
t("only a decided or expired card is old; a waiting one never folds", /var isLive = inv\.state === "waiting" \|\| inv\.state === "answering";[\s\S]{0,300}!isLive \? " is-old"/.test(html));
t("the button names what it opens, in both languages", html.includes("Ver o que foi o convite") && html.includes("Show what we were invited to"));
process.exit(fails ? 1 : 0);
