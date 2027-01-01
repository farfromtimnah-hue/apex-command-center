// Writes help/guides-public.json: the ONLY guide file the website publishes.
//
//   node scripts/build-public-guides.mjs          write the file
//   node scripts/build-public-guides.mjs --check  exit 1 when the file on disk is not what this would write
//
// help/guides.json holds every guide (the Worker bundles it and serves each one only to the login that may see it). That file
// is kept OFF the website (_config.yml, exclude). The website gets this cut down copy: the guides a signed out visitor may see
// (who holds the "public" group), nothing with a "feature", nothing that is staff only. Guides that only some businesses may
// see (the client Social guides) reach a person only through the Worker's gate (helpGuideVisibleTo + helpViewerFeatures).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const HelpCore = require("../help-core.js");
const SRC = new URL("../help/guides.json", import.meta.url);
const OUT = new URL("../help/guides-public.json", import.meta.url);

export function buildPublic(full) {
    const groups = {};
    const guides = [];
    for (const g of full.guides) {
        // the Worker's own rule (help-core is its tested twin), for a signed out visitor with no features
        if (!HelpCore.guideVisibleTo(g, full.groups, null, [])) { continue; }
        if (HelpCore.guideAudience(g) !== "client") { continue; }
        if (Object.prototype.hasOwnProperty.call(g, "feature")) { continue; }
        guides.push(g);
        for (const name of g.who || []) { if (full.groups && Array.isArray(full.groups[name])) { groups[name] = full.groups[name]; } }
    }
    const keep = new Set(guides.map((g) => g.id));
    const pages = {};
    for (const [k, p] of Object.entries(full.pages || {})) {
        const ids = (p.guides || []).filter((id) => keep.has(id));
        if (ids.length) { pages[k] = Object.assign({}, p, { guides: ids }); }
    }
    return { version: full.version, groups, guides, pages };
}

export const publicText = () => JSON.stringify(buildPublic(JSON.parse(readFileSync(SRC, "utf8"))), null, 2) + "\n";

if (process.argv[1] && process.argv[1].endsWith("build-public-guides.mjs")) {
    const text = publicText();
    if (process.argv.includes("--check")) {
        let have = ""; try { have = readFileSync(OUT, "utf8"); } catch (e) { /* missing */ }
        if (have !== text) { console.log("help/guides-public.json is out of date: run node scripts/build-public-guides.mjs"); process.exit(1); }
        console.log("help/guides-public.json is up to date"); process.exit(0);
    }
    writeFileSync(OUT, text);
    console.log("wrote help/guides-public.json: " + JSON.parse(text).guides.map((g) => g.id).join(", "));
}
