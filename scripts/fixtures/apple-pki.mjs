// A TEST certificate chain that looks like Apple's: root, intermediate, leaf, with the marker
// extensions, built here with node:crypto and a small DER writer. No Apple key, no network.
// The root is TEST ONLY: tests pass its fingerprint to the verifier as a function argument.
// Everything made here is UNPROVEN against Apple's real certificates and real signed notices.
import { generateKeyPairSync, createSign, sign as cryptoSign, X509Certificate, randomUUID } from "node:crypto";

export const OID_LEAF = "1.2.840.113635.100.6.11.1";
export const OID_INTERMEDIATE = "1.2.840.113635.100.6.2.1";

function len(n) {
  if (n < 128) { return Buffer.from([n]); }
  const bytes = []; let v = n; while (v > 0) { bytes.unshift(v & 255); v = Math.floor(v / 256); }
  return Buffer.from([0x80 | bytes.length].concat(bytes));
}
const tlv = (tag, content) => Buffer.concat([Buffer.from([tag]), len(content.length), content]);
const seq = (...a) => tlv(0x30, Buffer.concat(a));
const set = (...a) => tlv(0x31, Buffer.concat(a));
const int = (n) => { let h = n.toString(16); if (h.length % 2) { h = "0" + h; } let b = Buffer.from(h, "hex"); if (b[0] & 0x80) { b = Buffer.concat([Buffer.from([0]), b]); } return tlv(0x02, b); };
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const octet = (b) => tlv(0x04, b);
const utf8 = (s) => tlv(0x0c, Buffer.from(s, "utf8"));
const bits = (b) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
export function oid(s) {
  const p = s.split(".").map(Number); const out = [p[0] * 40 + p[1]];
  for (let i = 2; i < p.length; i++) {
    let v = p[i]; const chunk = [v & 127]; v = Math.floor(v / 128);
    while (v > 0) { chunk.unshift((v & 127) | 128); v = Math.floor(v / 128); }
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}
const utc = (d) => { const p = (n) => String(n).padStart(2, "0"); const s = p(d.getUTCFullYear() % 100) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + "Z"; return tlv(0x17, Buffer.from(s, "ascii")); };
const name = (cn) => seq(set(seq(oid("2.5.4.3"), utf8(cn))));
const ext = (o, critical, valueDer) => seq(oid(o), ...(critical ? [bool(true)] : []), octet(valueDer));

export function newKey() { return generateKeyPairSync("ec", { namedCurve: "P-256" }); }

// opts: cn, issuerCn, pub (KeyObject), signKey (KeyObject of the issuer), notBefore, notAfter, ca, markers (OID strings)
export function makeCert(o) {
  const exts = [];
  exts.push(ext("2.5.29.19", true, o.ca ? seq(bool(true)) : seq()));
  (o.markers || []).forEach((m) => exts.push(ext(m, false, Buffer.from([0x05, 0x00]))));
  const sigAlg = seq(oid("1.2.840.10045.4.3.2"));
  const tbs = seq(
    tlv(0xa0, int(2)), int(Math.floor(Math.random() * 1e9) + 1), sigAlg, name(o.issuerCn), seq(utc(o.notBefore), utc(o.notAfter)), name(o.cn),
    Buffer.from(o.pub.export({ type: "spki", format: "der" })), tlv(0xa3, seq(...exts))
  );
  const signer = createSign("sha256"); signer.update(tbs);
  const sig = signer.sign({ key: o.signKey, dsaEncoding: "der" });
  return seq(tbs, sigAlg, bits(sig));
}

const DAY = 86400000;
// A full chain. over: overrides to break one thing at a time.
export function buildChain(over) {
  over = over || {};
  const now = Date.now();
  const rootK = newKey(), interK = newKey(), leafK = newKey();
  const valid = { notBefore: new Date(now - 30 * DAY), notAfter: new Date(now + 300 * DAY) };
  const pick = (k, d) => (over[k] === undefined ? d : over[k]);
  const root = makeCert(Object.assign({ cn: "Test Apple Root", issuerCn: "Test Apple Root", pub: rootK.publicKey, signKey: rootK.privateKey, ca: pick("rootCa", true), markers: [] }, pick("rootDates", valid)));
  const inter = makeCert(Object.assign({ cn: "Test Apple Intermediate", issuerCn: "Test Apple Root", pub: interK.publicKey, signKey: pick("interSignKey", rootK.privateKey), ca: pick("interCa", true), markers: pick("interMarkers", [OID_INTERMEDIATE]) }, pick("interDates", valid)));
  const leaf = makeCert(Object.assign({ cn: pick("leafCn", "Test Apple Leaf"), issuerCn: "Test Apple Intermediate", pub: leafK.publicKey, signKey: pick("leafSignKey", interK.privateKey), ca: pick("leafCa", false), markers: pick("leafMarkers", [OID_LEAF]) }, pick("leafDates", valid)));
  return { root, inter, leaf, rootK, interK, leafK, fingerprint: new X509Certificate(root).fingerprint256, x5c: [leaf, inter, root].map((d) => d.toString("base64")) };
}

const b64u = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// A signed JWS the way Apple signs: ES256, the x5c chain in the header, the signature as raw r||s.
export function signJws(payload, chain, o) {
  o = o || {};
  const header = Object.assign({ alg: "ES256", x5c: chain.x5c }, o.header || {});
  if (o.header && o.header.x5c === null) { delete header.x5c; }
  const input = b64u(JSON.stringify(header)) + "." + b64u(typeof payload === "string" ? payload : JSON.stringify(payload));
  const sig = cryptoSign("sha256", Buffer.from(input), { key: o.key || chain.leafK.privateKey, dsaEncoding: "ieee-p1363" });
  return input + "." + b64u(o.sigBytes || sig);
}
export { b64u, randomUUID };
