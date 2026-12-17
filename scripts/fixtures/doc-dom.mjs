// A small DOM for tests that run a page's own script and read what it draws.
// Parses the page markup and innerHTML strings; supports the selectors the
// owner preview uses (tag, .class, #id, [attr], :first-child, " " and ">").
const VOID = new Set(["br", "img", "input", "meta", "link", "hr"]);
const decode = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&middot;/g, "·").replace(/&amp;/g, "&");

class Text {
  constructor(v) { this.nodeType = 3; this.nodeValue = v; this.parentNode = null; }
}
export class El {
  constructor(tag, attrs = {}) {
    this.nodeType = 1; this.tag = tag; this.attrs = attrs; this.childNodes = []; this.parentNode = null;
    this.style = { setProperty() {} }; this.listeners = {}; this.disabled = "disabled" in attrs; this.hidden = "hidden" in attrs; this.value = attrs.value || "";
  }
  get id() { return this.attrs.id || ""; }
  set id(v) { this.attrs.id = v; }
  get className() { return this.attrs.class || ""; }
  set className(v) { this.attrs.class = v; }
  get classList() {
    const el = this, list = () => el.className.split(/\s+/).filter(Boolean);
    const set = (c, on) => { const l = list().filter(x => x !== c); if (on) { l.push(c); } el.className = l.join(" "); };
    return { contains: c => list().includes(c), add: c => set(c, true), remove: c => set(c, false), toggle: (c, on) => set(c, on === undefined ? !list().includes(c) : on) };
  }
  append(node) { node.parentNode = this; this.childNodes.push(node); return node; }
  appendChild(node) { return this.append(node); }
  insertBefore(node, ref) { node.parentNode = this; this.childNodes.splice(this.childNodes.indexOf(ref), 0, node); return node; }
  set innerHTML(html) { this.childNodes = []; parse(String(html), this); }
  get innerHTML() { return this.childNodes.map(serialize).join(""); }
  set textContent(v) { this.childNodes = []; this.append(new Text(String(v))); }
  get textContent() { return this.childNodes.map(n => n.nodeType === 3 ? n.nodeValue : n.textContent).join(""); }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  hasAttribute(n) { return n in this.attrs; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  scrollIntoView() {}
  getContext() { return { setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {} }; }
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0 }; }
  all() { const out = []; for (const n of this.childNodes) { if (n.nodeType === 1) { out.push(n, ...n.all()); } } return out; }
  querySelectorAll(sel) {
    const groups = sel.split(",").map(g => g.trim().replace(/\s*>\s*/g, " >").split(/\s+/));
    return this.all().filter(el => groups.some(parts => matches(el, parts, parts.length - 1)));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}
function simple(el, part) {
  for (const t of part.replace(/^>/, "").match(/:first-child|\[[a-z-]+\]|[.#]?[A-Za-z0-9_-]+/g)) {
    if (t === ":first-child") { if (el.parentNode.childNodes.filter(n => n.nodeType === 1)[0] !== el) { return false; } }
    else if (t[0] === "[") { if (!el.hasAttribute(t.slice(1, -1))) { return false; } }
    else if (t[0] === ".") { if (!el.classList.contains(t.slice(1))) { return false; } }
    else if (t[0] === "#") { if (el.id !== t.slice(1)) { return false; } }
    else if (el.tag !== t) { return false; }
  }
  return true;
}
function matches(el, parts, i) {
  if (!simple(el, parts[i])) { return false; }
  if (i === 0) { return true; }
  if (parts[i][0] === ">") { return !!el.parentNode && matches(el.parentNode, parts, i - 1); }
  for (let p = el.parentNode; p; p = p.parentNode) { if (matches(p, parts, i - 1)) { return true; } }
  return false;
}
function serialize(n) {
  if (n.nodeType === 3) { return n.nodeValue; }
  const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${v}"`).join("");
  return `<${n.tag}${attrs}>` + (VOID.has(n.tag) ? "" : n.innerHTML + `</${n.tag}>`);
}
export function parse(html, root) {
  let cur = root;
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*\/?>|([^<]+|<)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[1]) { for (let p = cur; p && p !== root; p = p.parentNode) { if (p.tag === m[1].toLowerCase()) { cur = p.parentNode; break; } } }
    else if (m[2]) {
      const attrs = {};
      for (const a of m[3].matchAll(/([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) { attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? ""); }
      const el = cur.append(new El(m[2].toLowerCase(), attrs));
      if (!VOID.has(el.tag)) { cur = el; }
    } else if (m[4] !== undefined) { cur.append(new Text(decode(m[4]))); }
  }
  return root;
}
export function makeDocument(bodyHtml) {
  const root = new El("html");
  const body = root.append(new El("body"));
  parse(bodyHtml, body);
  return {
    body, documentElement: root, title: "", listeners: {},
    getElementById: id => root.all().find(e => e.id === id) || null,
    querySelectorAll: s => root.querySelectorAll(s),
    querySelector: s => root.querySelector(s),
    createElement: t => new El(t),
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  };
}
