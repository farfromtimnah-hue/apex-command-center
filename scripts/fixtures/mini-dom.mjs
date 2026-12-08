// A very small stand in page for scripts that build their own dialogs with
// createElement and textContent. It runs the REAL script text; only the page
// around it is a stand in. Timers are fake so a test can step them.
function Node(tag, doc) {
  this.tagName = String(tag).toUpperCase();
  this.ownerDocument = doc;
  this.children = [];
  this.parentNode = null;
  this.attributes = {};
  this.listeners = {};
  this.style = {};
  this.hidden = false;
  this.disabled = false;
  this.id = "";
  this.className = "";
  this._text = "";
}
Object.defineProperty(Node.prototype, "textContent", {
  get: function () { return this.children.length ? this.children.map(function (c) { return c.textContent; }).join(" ") : this._text; },
  set: function (v) { this.children = []; this._text = String(v); }
});
Node.prototype.appendChild = function (c) { if (c.parentNode) { c.parentNode.removeChild(c); } c.parentNode = this; this.children.push(c); return c; };
Node.prototype.insertBefore = function (c, ref) {
  if (c.parentNode) { c.parentNode.removeChild(c); }
  c.parentNode = this;
  const i = this.children.indexOf(ref);
  if (i === -1) { this.children.push(c); } else { this.children.splice(i, 0, c); }
  return c;
};
Object.defineProperty(Node.prototype, "firstChild", { get: function () { return this.children[0] || null; } });
Node.prototype.removeChild = function (c) { this.children = this.children.filter(function (x) { return x !== c; }); c.parentNode = null; return c; };
Node.prototype.remove = function () { if (this.parentNode) { this.parentNode.removeChild(this); } };
Node.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); if (k === "id") { this.id = String(v); } };
Node.prototype.getAttribute = function (k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; };
Node.prototype.addEventListener = function (t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); };
Node.prototype.focus = function () { this.ownerDocument.activeElement = this; };
Node.prototype.click = function () {
  if (this.disabled) { return; }
  const ev = { target: this, preventDefault: function () {}, stopPropagation: function () {} };
  if (this.onclick) { this.onclick(ev); }
  (this.listeners.click || []).forEach(function (fn) { fn(ev); });
};

function walk(n, visit) { visit(n); n.children.forEach(function (c) { walk(c, visit); }); }
function shown(n) { while (n) { if (n.hidden || n.style.display === "none") { return false; } n = n.parentNode; } return true; }

export function loadPage(sources, extra) {
  const doc = {};
  doc.createElement = function (t) { return new Node(t, doc); };
  doc.body = new Node("body", doc);
  doc.head = new Node("head", doc);
  doc.documentElement = new Node("html", doc);
  doc.getElementById = function (id) { let hit = null; [doc.head, doc.body].forEach(function (r) { walk(r, function (n) { if (!hit && n.id === id) { hit = n; } }); }); return hit; };
  doc.addEventListener = function () {};
  const opened = [], navigated = [], timers = [];
  let now = 0;
  const location = {};
  Object.defineProperty(location, "href", { get: function () { return "https://apex.test/portal.html"; }, set: function (v) { navigated.push(String(v)); } });
  location.replace = function (v) { navigated.push(String(v)); };
  location.assign = function (v) { navigated.push(String(v)); };
  const win = Object.assign({
    document: doc, location: location,
    open: function (u) { opened.push(String(u)); return null; },
    setTimeout: function (fn, ms) { timers.push({ at: now + (ms || 0), fn: fn }); return timers.length; },
    clearTimeout: function () {},
    encodeURIComponent: encodeURIComponent, Promise: Promise
  }, extra || {});
  win.window = win;
  const names = Object.keys(win);
  sources.forEach(function (src) {
    new Function(...names, src)(...names.map(function (k) { return win[k]; }));
  });
  const all = function () { const out = []; walk(doc.body, function (n) { out.push(n); }); return out; };
  const clickable = function (label) { return all().filter(function (n) { return (n.tagName === "BUTTON" || n.tagName === "A") && shown(n) && n.textContent === label; }); };
  return {
    win: win, doc: doc, opened: opened, navigated: navigated, all: all, shown: shown,
    text: function () { return all().filter(function (n) { return !n.children.length && shown(n) && n.tagName !== "STYLE"; }).map(function (n) { return n._text; }).filter(Boolean).join(" "); },
    buttons: function () { return all().filter(function (n) { return (n.tagName === "BUTTON" || n.tagName === "A") && shown(n); }); },
    visibleButton: function (label) { return clickable(label).length > 0; },
    click: function (label) { const b = clickable(label)[0]; if (!b) { throw new Error("no visible button: " + label); } b.click(); return b; },
    tick: function (ms) { now += ms; timers.splice(0).forEach(function (t) { if (t.at <= now) { t.fn(); } else { timers.push(t); } }); },
    settle: async function () { for (let i = 0; i < 20; i++) { await new Promise(function (r) { setImmediate(r); }); } }
  };
}
