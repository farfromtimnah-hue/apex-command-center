// Google's reviewers open the app home page and /join/. Each must show, in the page SOURCE (not built by JavaScript), a one line
// description of the app and what the YouTube connection does, and visible Privacy and Terms links, in English and Portuguese.
// The privacy page must list the YouTube permissions in its general Google section and carry the YouTube promises.
//   node scripts/test-public-pages-google-review.mjs
import { existsSync, readFileSync, readdirSync } from "node:fs";

let passes = 0, fails = 0;
const t = (label, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    if (ok) { passes++; console.log("PASS  " + label); } else { fails++; console.log("FAIL  " + label + "\n        expected " + JSON.stringify(expected) + "\n        got      " + JSON.stringify(actual)); }
};
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
// What a crawler reads without running scripts: the markup with <script> and <style> blocks and comments removed.
const crawl = (html) => html.replace(/<!--[\s\S]*?-->/g, "").replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
const hrefs = (html) => Array.from(html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/gi)).map((m) => m[1]);
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&rsquo;/g, "'").replace(/&eacute;/g, "é").replace(/&iacute;/g, "í").replace(/&ecirc;/g, "ê").replace(/&ccedil;/g, "ç").replace(/&oacute;/g, "ó").replace(/&atilde;/g, "ã").replace(/&amp;/g, "&").replace(/\s+/g, " ");

const P = "https://apex.resonateai.online/privacy.html", T = "https://apex.resonateai.online/terms.html";
t("the live pages the links must reach exist in the repo (they deploy with the push)", [existsSync(new URL("../privacy.html", import.meta.url)), existsSync(new URL("../terms.html", import.meta.url))], [true, true]);

// ---- the app home page --------------------------------------------------------------------------------------------------------
{
    const src = crawl(read("index.html"));
    const links = hrefs(src);
    t("home: a Privacy link and a Terms link are in the source (relative, so they resolve to the live pages on this domain)", [links.includes("privacy.html"), links.includes("terms.html")], [true, true]);
    t("home: the link text is there in English and in Portuguese", [/Privacy Policy/.test(src), /Terms of Use/.test(src), /Pol&iacute;tica de Privacidade/.test(src), /Termos de Uso/.test(src)], [true, true, true, true]);
    const en = text((src.match(/<span class="show-en">(Apex Command Center is[\s\S]*?)<\/span>/) || [])[1] || ""), pt = text((src.match(/<span class="show-pt">(O Apex Command Center[\s\S]*?)<\/span>/) || [])[1] || "");
    t("home: the one line says what Apex is and what the YouTube connection does (publish the business's own videos, read the channel's own statistics), in English", [/business system for service companies/.test(en), /connect its own YouTube channel/.test(en), /publishes the videos it schedules/.test(en), /reads that same channel's own statistics/.test(en)], [true, true, true, true]);
    t("home: and in Portuguese", [/sistema para empresas de serviços/.test(pt), /próprio canal do YouTube/.test(pt), /publicar os vídeos que ela agenda/.test(pt), /estatísticas desse mesmo canal/.test(pt)], [true, true, true, true]);
    t("home: the text is plain markup (no script writes it)", /home-about/.test(read("index.html").replace(/<script[\s\S]*?<\/script>/gi, "")) && !/home-about|legal-footer/.test((read("index.html").match(/<script[\s\S]*?<\/script>/gi) || []).join("")), true);
}

// ---- /join/ (English) and /join/pt/ (Portuguese): every page carries the links; the front page carries the description ----------
{
    const dirs = [["join", "Privacy", "Terms"], ["join/pt", "Privacidade", "Termos"]];
    for (const [dir, pw, tw] of dirs) {
        const files = readdirSync(new URL("../" + dir, import.meta.url)).filter((f) => f.endsWith(".html"));
        const missing = files.filter((f) => {
            const src = crawl(read(dir + "/" + f));
            const a = Array.from(src.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([^<]*)<\/a>/gi)).map((m) => [m[1], m[2]]);
            return !(a.some((x) => x[0] === P && x[1] === pw) && a.some((x) => x[0] === T && x[1] === tw));
        });
        t(dir + ": all " + files.length + " pages have the visible " + pw + " and " + tw + " links to the live pages", missing, []);
    }
    const en = text(crawl(read("join/index.html"))), pt = text(crawl(read("join/pt/index.html")));
    t("join: the front page says, in English, what the YouTube connection does", [/connect its own YouTube channel/.test(en), /publishes the videos that business schedules/.test(en), /reads that same channel's own statistics/.test(en)], [true, true, true]);
    t("join: and in Portuguese", [/conectar o seu próprio canal do YouTube/.test(pt), /publica os vídeos que a empresa agenda/.test(pt), /estatísticas desse mesmo canal/.test(pt)], [true, true, true]);
    t("join: the languages keep the same number of links in the footer", [(read("join/index.html").match(/<p class="links">.*?<\/p>/) || [""])[0].split("<a ").length, (read("join/pt/index.html").match(/<p class="links">.*?<\/p>/) || [""])[0].split("<a ").length], [7, 7]);
}

// ---- the privacy page ---------------------------------------------------------------------------------------------------------
{
    const src = read("privacy.html");
    const google = src.slice(src.indexOf("<h2>Google account data</h2>"), src.indexOf("<h2>Stripe</h2>"));
    t("privacy: the general Google section (English) now lists the three YouTube permissions, says they apply only if a channel is connected, and points to the YouTube section", [/youtube\.readonly/.test(google), /yt-analytics\.readonly/.test(google), /youtube\.upload/.test(google), /only if you connect your own YouTube channel/.test(google), /details are in the YouTube section below/.test(google)], [true, true, true, true, true]);
    t("privacy: and the Portuguese one does too", [/youtube\.readonly/.test(google.split('<h3 lang="pt">')[1] || ""), /yt-analytics\.readonly/.test(google.split('<h3 lang="pt">')[1] || ""), /youtube\.upload/.test(google.split('<h3 lang="pt">')[1] || ""), /s&oacute; se voc&ecirc; conectar o seu pr&oacute;prio canal do YouTube/.test(google)], [true, true, true, true]);
    const yt = src.slice(src.indexOf('<h2 id="youtube">YouTube</h2>'), src.indexOf("<h2>What we never do</h2>"));
    const enPart = yt.split('<h3 lang="pt" id="youtube-pt">')[0], ptPart = yt.split('<h3 lang="pt" id="youtube-pt">')[1] || "";
    t("privacy: the YouTube section has the human access promise, the privacy contact line, the Limited Use sentence, the Google policy links and the 7 day deletion (English)", [/people at Apex cannot read your YouTube data/.test(enPart), /Questions about privacy and how we handle your YouTube data: <a href="mailto:support@resonateai\.online">/.test(enPart), /adhere to <a href="https:\/\/developers\.google\.com\/terms\/api-services-user-data-policy">Google API Services User Data Policy<\/a>, including the Limited Use requirements/.test(enPart), /youtube\.com\/t\/terms/.test(enPart), /google\.com\/policies\/privacy/.test(enPart), /within 7 days/.test(enPart)], [true, true, true, true, true, true]);
    t("privacy: the same in Portuguese", [/n&atilde;o podem ler os seus dados do YouTube/.test(ptPart), /D&uacute;vidas sobre privacidade e sobre como tratamos os seus dados do YouTube: <a href="mailto:support@resonateai\.online">/.test(ptPart), /requisitos de Uso Limitado/.test(ptPart), /7 dias/.test(ptPart)], [true, true, true, true]);
    t("privacy: the made for kids answer is described (saved with the post, sent to YouTube, never answered by Apex), in both languages", [/answer whether it is made for kids/.test(enPart), /Apex never answers for you/.test(enPart), /se ele &eacute; feito para crian&ccedil;as/.test(ptPart), /O Apex nunca responde por voc&ecirc;/.test(ptPart)], [true, true, true, true]);
    t("privacy: the page date is the US format and the document version is unchanged (a change of version would ask everyone to accept again)", [/last updated January 2, 2027/.test(src), /content="2026-12-07\.1"/.test(src)], [true, true]);
}
console.log("\n" + passes + " passed, " + fails + " failed");
process.exit(fails ? 1 : 0);
