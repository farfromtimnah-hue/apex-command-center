// Offline check: the public affiliate page (apex.resonateai.online/affiliate/, English and /pt/).
//
//   node scripts/test-affiliate-page.mjs
import { readFileSync, existsSync } from "node:fs";
const rd = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const pages = { en: rd("affiliate/index.html"), pt: rd("affiliate/pt/index.html") };
const css = rd("affiliate/affiliate.css");
const ig = rd("ig/index.html");
let fails = 0;
const t = (label, ok) => { if (!ok) { fails++; } console.log((ok ? "PASS" : "FAIL") + "  " + label); };

for (const [k, html] of Object.entries(pages)) {
  const all = html + css;
  t(k + ": form posts to the existing website waitlist link", html.includes("/api/apex-referral/yeraxfdddxpz5b"));
  t(k + ": every request is stored as pending review, not approved", html.includes("AFFILIATE REQUEST, PENDING REVIEW. Not approved.") && html.includes("origem_detalhe: CHANNEL") && html.includes("CHANNEL = 'Affiliate page'"));
  t(k + ": a name is required, one contact method is checked, honeypot and elapsed time are sent", /id="f-name"[^>]*required/.test(html) && html.includes("e-all") && html.includes('name="website"') && html.includes("elapsed_ms"));
  t(k + ": every field has a length limit", ["f-name", "f-phone", "f-email", "f-biz"].every((id) => new RegExp('id="' + id + '"[^>]*maxlength="\\d+"').test(html)));
  t(k + ": no outside scripts, fonts or analytics", !/<script[^>]+src=/.test(html.replace(/<script src="\.\.\/(\.\.\/)?join\/count\.js\?v=\d+"><\/script>/, "")) && !/https?:\/\/(?!apex-api\.farfromtimnah\.workers\.dev|apex\.resonateai\.online)/.test(html.replace(/xmlns="[^"]*"/g, "")) && !/fonts\.googleapis|gtag|analytics|fbq|hotjar/i.test(all) && !/url\(\s*['"]?https?:/.test(css));
  t(k + ": no hex colors on the page or in its stylesheet (theme-color meta aside)", (all.replace(/<meta name="theme-color"[^>]*>/, "").match(/#[0-9a-fA-F]{3,8}\b/g) || []).filter((h) => !/^#(main|request|how|see|plan|card|rq-|e-|f-|done)/.test(h)).length === 0);
  t(k + ": never promises acceptance (no 'join now', 'become an affiliate today', 'you are an affiliate')", !/join now|today|you are (now )?an affiliate|voc\u00ea (j\u00e1 )?\u00e9 (um )?afiliado|junte-se agora|garantid[oa]s? (que|ganhos)/i.test(html.replace(/Nothing is guaranteed|Nada \u00e9 garantido|not guaranteed|n\u00e3o s\u00e3o garantidos/g, "")));
  t(k + ": says every request is reviewed", k === "en" ? /reviews every affiliate request/.test(html) && /Every request is reviewed/.test(html) : /analisa cada pedido/.test(html) && /Cada pedido \u00e9 analisado/.test(html));
  t(k + ": the commission numbers are exactly the plan", ["20%", "25%", "30%", "7%", "8.5%", "10%", "$100", "$200", "$300", "$69.93", "$167.93", "$84.92", "$203.92", "$99.90", "$239.90", "$999", "$2,399", "$99", "$249"].every((n) => html.includes(n)));
  t(k + ": US dollars and US formats only (no comma decimals, no R$ or US$)", !/\d,\d\d\b(?!\d)/.test(html.replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg>/g, "").replace(/\$\d{1,3}(,\d{3})+/g, "")) && !/R\$|US\$|\d{2}\/\d{2}\/\d{4}/.test(html));
  t(k + ": its sign up link goes to the same language pay page", k === "en" ? html.includes('href="../join/pay.html"') : html.includes('href="../../join/pt/pay.html"'));
  t(k + ": both language links exist", html.includes('hreflang="en"') && html.includes('hreflang="pt-BR"'));
  t(k + ": QR is a sample pointing at the affiliate page, with no real link in the page", html.includes('class="qr"') && !/[?&]ref=|\/apex-referral\.html/.test(html));
  t(k + ": every image file exists and has alt text", [...html.matchAll(/<img src="([^"]+)"([^>]*)>/g)].every((m) => /alt="/.test(m[2]) && (m[1].startsWith("../join/") || m[1].startsWith("../../join/") || existsSync(new URL("../affiliate/" + (k === "pt" ? "pt/" : "") + m[1], import.meta.url)))));
}
t("the table is real table markup with row and column headers", (pages.en.match(/<th scope="col">/g) || []).length === 7 && (pages.en.match(/<th scope="row">/g) || []).length === 6);
t("the glass look is CSS only: blur, saturation, rounded panels", /backdrop-filter:blur\(\d+px\) saturate\(/.test(css) && /border-radius:1\.75rem/.test(css));
const igbr = rd("igbr/index.html");
t("English Instagram page: the pill still toggles the form and a text link to the English affiliate page shows only in affiliate mode", ig.includes('id="aff"') && ig.includes("aff.addEventListener('click'") && /id="more" href="\.\.\/affiliate\/\?src=ig" hidden>More about the affiliate program</.test(ig) && ig.includes("$('more').hidden = !affiliate"));
t("Portuguese Instagram page: same, to the Portuguese affiliate page", igbr.includes('id="aff"') && /id="more" href="\.\.\/affiliate\/pt\/\?src=igbr" hidden>Saiba mais sobre o programa de afiliados</.test(igbr) && igbr.includes("$('more').hidden = !affiliate"));
t("the affiliate page keeps a clean source tag in the note", pages.en.includes("srcTag") && pages.en.includes("[a-z0-9-]{1,30}"));
process.exit(fails ? 1 : 0);
