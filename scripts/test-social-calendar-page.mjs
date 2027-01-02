// Post Scheduler: the page rules (written BEFORE social-calendar.html).
//   node scripts/test-social-calendar-page.mjs
import vm from "node:vm";
import { t, finish, read } from "./social-scheduler-test-kit.mjs";

const page = read("social-calendar.html");
const inbox = read("social-inbox.html"), social = read("social.html");
const scripts = [...page.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const code = scripts.join("\n");

t("page exists and is long enough to be real", page.length > 20000, true);
t("it carries the same chrome as social.html", ["native-bridge.js", "mobile.css", "fonts.css", "bs-ui.js", "nav.js", "bs.css"].every((f) => page.includes(f) || !social.includes(f)), true);
t("it loads the shared month grid", [/calendar-grid\.js\?v=/.test(page), /calendar-grid\.css\?v=/.test(page)], [true, true]);
t("every inline script parses", scripts.every((s) => { try { new vm.Script(s); return true; } catch (e) { return false; } }), true);

// user text only through textContent
t("no innerHTML, outerHTML, insertAdjacentHTML or document.write in the page script", /innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(code), false);
t("no confirm, alert or prompt", /\b(confirm|alert|prompt)\s*\(/.test(code), false);
t("no eval or Function constructor", /\beval\s*\(|new Function\s*\(/.test(code), false);
t("no fixed inline style attributes in the markup", /\sstyle="/.test(page.replace(/<script[\s\S]*?<\/script>/g, "")), false);

// no outside scripts or fonts beyond what social.html already loads
const hosts = (h) => new Set([...h.matchAll(/<(?:script|link)[^>]+(?:src|href)="(https?:\/\/[^"\/]+)/g)].map((m) => m[1]));
const allowed = hosts(social); const mine = hosts(page);
t("no outside script or font host that social.html does not already use", [...mine].filter((h) => !allowed.has(h)), []);
t("no session replay or analytics", /hotjar|fullstory|clarity\.ms|google-analytics|googletagmanager|mixpanel|segment\.com|logrocket/i.test(page), false);

// colors: nothing new
const hex = (h) => new Set((h.match(/(?<![&\w])#[0-9a-fA-F]{3,8}\b/g) || []).map((x) => x.toLowerCase()));
const known = new Set([...hex(social), ...hex(inbox), ...hex(read("calendar-grid.css")), ...hex(read("bs.css")), ...hex(read("mobile.css"))]);
t("no new hex colors", [...hex(page)].filter((c) => !known.has(c)), []);

// Portuguese and English
const count = (re) => (page.match(re) || []).length;
t("show-pt and show-en come in pairs", count(/class="[^"]*\bshow-pt\b/g), count(/class="[^"]*\bshow-en\b/g));
t("there are visible bilingual labels", count(/class="[^"]*\bshow-pt\b/g) > 10, true);
const tCalls = [...code.matchAll(/\bt\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*(,\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)/g)];
t("every t(...) call in the script has a Portuguese and an English text", tCalls.filter((m) => !m[2]).length, 0);
t("the script has bilingual strings", tCalls.length > 25, true);
for (const [label, pt, en] of [["Schedule", "Agendar", "Schedule"], ["Save as draft", "Salvar como rascunho", "Save as draft"], ["New post", "Nova publicação", "New post"], ["Needs you", "Precisa de você", "Needs you"]]) {
    t(label + " is in both languages", page.includes(pt) && page.includes(en), true);
}
t("the word Eastern is shown with the time", /Eastern/.test(page) && /Leste|ET/.test(page), true);
t("the 5 minute note is shown in both languages", /5 minutes/.test(page) && /5 minutos/.test(page), true);
t("time is shown with AM and PM, never 24 hour", [/AM|PM/.test(code), /hour12\s*:\s*false|hourCycle/.test(code)], [true, false]);
t("all six accounts are choosable (comes from the server list)", /accounts/.test(code), true);
t("every account has its own caption box", /caption/i.test(code), true);

// links
t("the menu has the page", /key:\s*"socialcalendar"[\s\S]{0,80}social-calendar\.html/.test(read("nav.js")), true);
t("social.html links to the calendar and keeps its own content", [/social-calendar\.html/.test(social), social.length > 40000], [true, true]);
t("the page calls only the staff routes (the posts, the media, and the YouTube connect for posting)", [...code.matchAll(/["'`](\/api\/[^"'`?]*)/g)].every((m) => /^\/api\/bs\/social\/(posts|media|boost\/(options|preview|create)$|youtube\/start$)/.test(m[1]) || /^\/api\/(role|users\/)/.test(m[1])), true);
t("the page never reads or shows a token", /access_token|sealed_token|Bearer\s+[A-Za-z0-9]{20}/.test(code.replace(/"Authorization":\s*"Bearer " \+ token/g, "")), false);
// a failed Schedule must not leave the sheet open to save the same drafts twice
{
  const at = code.indexOf("The draft was saved but not scheduled");
  const branch = at >= 0 ? code.slice(Math.max(0, at - 160), at + 400) : "";
  t("after a refused Schedule the sheet closes (no twin drafts on a second press)", [at >= 0, /closeSheet\(\)/.test(branch)], [true, true]);
}
finish();
