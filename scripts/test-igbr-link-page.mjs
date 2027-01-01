// Offline check: the Portuguese Instagram link page (apex.resonateai.online/igbr/).
//
//   node scripts/test-igbr-link-page.mjs
import { readFileSync } from "node:fs";
const html = readFileSync(new URL("../igbr/index.html", import.meta.url), "utf8");
const boot = readFileSync(new URL("../join/boot.js", import.meta.url), "utf8");
let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };

t("sign up pill goes to the Portuguese pay page with src=igbr", /id="signup" href="\.\.\/join\/pt\/pay\.html\?src=igbr&amp;lang=pt"/.test(html));
t("boot.js accepts and saves the igbr tag", /src && \/\^\[a-z0-9-\]\{1,30\}\$\/i\.test\(src\)/.test(boot) && /'igbr'/.test(boot));
t("the form posts to the existing website waitlist link", html.includes("/api/apex-referral/yeraxfdddxpz5b"));
t("the lead is named Instagram BR, the name the channel counts use", /origem_detalhe: CHANNEL/.test(html) && /CHANNEL = 'Instagram BR'/.test(html));
t("business name is required and one contact method is checked", html.includes("Informe o nome da empresa.") && html.includes("Informe um telefone ou e-mail"));
t("a honeypot and the elapsed time are sent", html.includes('name="website"') && html.includes("elapsed_ms"));
t("every field has a length limit", ["f-biz", "f-name", "f-phone", "f-email"].every(id => new RegExp('id="' + id + '"[^>]*maxlength="\\d+"').test(html)));
t("no outside scripts, fonts or analytics (only our own first party visit counter)", !/<script[^>]+src=/.test(html.replace(/<script src="\.\.\/join\/count\.js\?v=\d+"><\/script>/, "")) && !/fonts\.googleapis|gtag|analytics|fbq|hotjar/i.test(html));
t("no new hex colors (only the theme-color meta)", (html.replace(/<meta name="theme-color"[^>]*>/, "").match(/#[0-9a-fA-F]{3,8}\b/g) || []).filter(h => !/^#(main|lp-)/.test(h)).length === 0);
process.exit(fails ? 1 : 0);
