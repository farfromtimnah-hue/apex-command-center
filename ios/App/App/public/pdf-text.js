// The words inside a typed PDF, read in the browser so they can be searched.
// No outside code and no AI service: the browser's own decompression plus a
// small reader of the PDF's text commands. Best effort: a scan or a photo has
// no words to read, and an encrypted file or an unusual font gives "" for that
// part. Never throws.
(function (root) {
  "use strict";
  var MAX_BYTES = 8 * 1024 * 1024, MAX_CHARS = 20000, MAX_OBJECTS = 6000;

  function latin1(bytes) {
    var out = [], i = 0;
    while (i < bytes.length) { out.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 8192))); i += 8192; }
    return out.join("");
  }
  function toBytes(s) {
    var b = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) { b[i] = s.charCodeAt(i) & 255; }
    return b;
  }
  function inflate(s) {
    try {
      var ds = new DecompressionStream("deflate");
      var stream = new Blob([toBytes(s)]).stream().pipeThrough(ds);
      return new Response(stream).arrayBuffer().then(function (ab) { return latin1(new Uint8Array(ab)); }).catch(function () { return ""; });
    } catch (e) { return Promise.resolve(""); }
  }
  // Every "n g obj ... endobj": { id, dict, stream (raw) }.
  function objects(text) {
    var out = [], re = /(\d+)\s+\d+\s+obj\b/g, m;
    while ((m = re.exec(text)) && out.length < MAX_OBJECTS) {
      var start = re.lastIndex, end = text.indexOf("endobj", start), s = text.indexOf("stream", start);
      if (end < 0) { break; }
      if (s >= 0 && s < end) {
        var dict = text.slice(start, s), p = s + 6;
        if (text.charAt(p) === "\r") { p++; }
        if (text.charAt(p) === "\n") { p++; }
        var len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
        var stop = len ? p + Number(len[1]) : -1;
        if (stop < 0 || text.slice(stop, stop + 20).indexOf("endstream") < 0) {
          stop = text.indexOf("endstream", p);
          if (stop < 0) { break; }
          while (stop > p && (text.charAt(stop - 1) === "\n" || text.charAt(stop - 1) === "\r")) { stop--; }
        }
        out.push({ id: Number(m[1]), dict: dict, raw: text.slice(p, stop) });
        end = text.indexOf("endobj", stop);
        if (end < 0) { break; }
      } else {
        out.push({ id: Number(m[1]), dict: text.slice(start, end), raw: null });
      }
      re.lastIndex = end + 6;
    }
    return out;
  }
  function decode(o) {
    if (o.raw === null) { return Promise.resolve(""); }
    var f = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(o.dict);
    if (!f) { return Promise.resolve(o.raw); }
    if (/^\[?\s*\/FlateDecode\s*\]?$/.test(f[1]) && !/\/Predictor/.test(o.dict)) { return inflate(o.raw); }
    return Promise.resolve("");
  }
  function hexCode(h) { return parseInt(h, 16); }
  function uni(h) {
    var s = "";
    for (var i = 0; i + 4 <= h.length; i += 4) { s += String.fromCharCode(parseInt(h.substr(i, 4), 16)); }
    return s || String.fromCharCode(parseInt(h, 16));
  }
  // A ToUnicode table: which letters a font's codes stand for.
  function cmap(src) {
    var map = {}, width = 0, m, block, re;
    var cs = /begincodespacerange\s*<([0-9A-Fa-f]+)>/.exec(src);
    if (cs) { width = cs[1].length / 2; }
    re = /beginbfchar([\s\S]*?)endbfchar/g;
    while ((block = re.exec(src))) {
      var pair = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
      while ((m = pair.exec(block[1]))) { map[hexCode(m[1])] = uni(m[2]); if (!width) { width = m[1].length / 2; } }
    }
    re = /beginbfrange([\s\S]*?)endbfrange/g;
    while ((block = re.exec(src))) {
      var range = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
      while ((m = range.exec(block[1]))) {
        var lo = hexCode(m[1]), hi = Math.min(hexCode(m[2]), lo + 4000);
        if (!width) { width = m[1].length / 2; }
        if (m[4]) {
          var base = uni(m[4]), last = base.charCodeAt(base.length - 1);
          for (var c = lo; c <= hi; c++) { map[c] = base.slice(0, -1) + String.fromCharCode(last + (c - lo)); }
        } else {
          var list = m[5].match(/<[0-9A-Fa-f]+>/g) || [];
          for (var k = 0; k < list.length && lo + k <= hi; k++) { map[lo + k] = uni(list[k].slice(1, -1)); }
        }
      }
    }
    return { map: map, width: width || 1 };
  }
  // The text commands of one page (or form).
  function readText(src, fonts, out) {
    var i = 0, n = src.length, stack = [], font = null, lastY = null;
    function str() {
      var s = "", depth = 1; i++;
      while (i < n) {
        var c = src.charAt(i);
        if (c === "\\") {
          var d = src.charAt(i + 1), oct = /^[0-7]{1,3}/.exec(src.substr(i + 1, 3));
          if (oct) { s += String.fromCharCode(parseInt(oct[0], 8)); i += 1 + oct[0].length; continue; }
          s += d === "n" ? "\n" : d === "r" ? "\r" : d === "t" ? "\t" : (d === "\n" || d === "\r") ? "" : d; i += 2; continue;
        }
        if (c === "(") { depth++; }
        if (c === ")") { depth--; if (!depth) { i++; break; } }
        s += c; i++;
      }
      return { s: s };
    }
    function hex() {
      var end = src.indexOf(">", i + 1); if (end < 0) { end = n; }
      var h = src.slice(i + 1, end).replace(/[^0-9A-Fa-f]/g, ""), s = ""; i = end + 1;
      if (h.length % 2) { h += "0"; }
      for (var k = 0; k < h.length; k += 2) { s += String.fromCharCode(parseInt(h.substr(k, 2), 16)); }
      return { s: s };
    }
    function show(o) {
      if (!o || o.s === undefined) { return; }
      if (font && font.cmap) {
        var w = font.cmap.width;
        for (var k = 0; k < o.s.length; k += w) {
          var code = 0; for (var b = 0; b < w; b++) { code = code * 256 + (o.s.charCodeAt(k + b) || 0); }
          var ch = font.cmap.map[code];
          if (ch !== undefined) { out.push(ch); } else if (w === 1) { out.push(o.s.charAt(k)); }
        }
      } else if (!font || !font.composite) { out.push(o.s); }
    }
    while (i < n && out.length < MAX_CHARS) {
      var c = src.charAt(i);
      if (c === "(") { stack.push(str()); continue; }
      if (c === "<") { if (src.charAt(i + 1) === "<") { i += 2; continue; } stack.push(hex()); continue; }
      if (c === "[") {
        var arr = []; i++;
        while (i < n && src.charAt(i) !== "]") {
          var a = src.charAt(i);
          if (a === "(") { arr.push(str()); }
          else if (a === "<") { arr.push(hex()); }
          else {
            var num = /^-?\d*\.?\d+/.exec(src.substr(i, 20));
            if (num) { arr.push(Number(num[0])); i += num[0].length; } else { i++; }
          }
        }
        i++; stack.push({ a: arr }); continue;
      }
      var tok = /^\/?[^\s()<>\[\]{}\/%]+/.exec(src.substr(i, 80));
      if (!tok) { i++; continue; }
      var t = tok[0]; i += t.length;
      if (t.charAt(0) === "/") { stack.push({ name: t.slice(1) }); continue; }
      if (/^-?\d*\.?\d+$/.test(t)) { stack.push(Number(t)); continue; }
      if (t === "Tf") { var f = stack[stack.length - 2]; font = (f && fonts[f.name]) || null; }
      else if (t === "Tj") { show(stack[stack.length - 1]); }
      else if (t === "'" || t === "\"") { out.push(" "); show(stack[stack.length - 1]); }
      else if (t === "TJ") {
        var list = stack[stack.length - 1];
        ((list && list.a) || []).forEach(function (e) { if (typeof e === "number") { if (e < -180) { out.push(" "); } } else { show(e); } });
      }
      else if (t === "Td" || t === "TD") { if (Math.abs(Number(stack[stack.length - 1]) || 0) > 0.01) { out.push(" "); } }
      else if (t === "Tm") { var y = Number(stack[stack.length - 1]) || 0; if (lastY !== null && Math.abs(y - lastY) > 0.5) { out.push(" "); } lastY = y; }
      else if (t === "T*") { out.push(" "); }
      else if (t === "BI") { var ei = src.indexOf("EI", i); i = ei < 0 ? n : ei + 2; }
      stack.length = 0;
    }
  }

  function apexPdfText(buffer) {
    var bytes;
    try { bytes = new Uint8Array(buffer); } catch (e) { return Promise.resolve(""); }
    if (!bytes.length || bytes.length > MAX_BYTES || typeof DecompressionStream !== "function") { return Promise.resolve(""); }
    var text = latin1(bytes);
    if (text.slice(0, 1024).indexOf("%PDF") < 0 || /\/Encrypt\s+\d+\s+\d+\s+R/.test(text)) { return Promise.resolve(""); }
    var list = objects(text), byId = {};
    list.forEach(function (o) { byId[o.id] = o; });
    // Objects packed inside object streams.
    var packed = list.filter(function (o) { return /\/Type\s*\/ObjStm/.test(o.dict); });
    return Promise.all(packed.map(function (o) {
      return decode(o).then(function (data) {
        var first = Number((/\/First\s+(\d+)/.exec(o.dict) || [])[1]) || 0;
        var head = data.slice(0, first).split(/\s+/).filter(Boolean).map(Number);
        for (var i = 0; i + 1 < head.length; i += 2) {
          var stop = i + 3 < head.length ? first + head[i + 3] : data.length;
          byId[head[i]] = { id: head[i], dict: data.slice(first + head[i + 1], stop), raw: null };
        }
      });
    })).then(function () {
      var all = Object.keys(byId).map(function (k) { return byId[k]; });
      var cmaps = {};
      return Promise.all(all.filter(function (o) { return /\/ToUnicode\s+\d+\s+\d+\s+R/.test(o.dict); }).map(function (o) {
        var id = Number(/\/ToUnicode\s+(\d+)/.exec(o.dict)[1]);
        if (!byId[id]) { return null; }
        return decode(byId[id]).then(function (src) { cmaps[o.id] = cmap(src); });
      })).then(function () {
        function fontsOf(dict, depth) {
          var fonts = {}, d = dict;
          var res = /\/Resources\s+(\d+)\s+\d+\s+R/.exec(d);
          if (res && byId[res[1]]) { d += byId[res[1]].dict; }
          var parent = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(dict);
          if (!/\/Font\b/.test(d) && parent && byId[parent[1]] && depth < 6) { return fontsOf(byId[parent[1]].dict, depth + 1); }
          var block = /\/Font\s*<<([\s\S]*?)>>/.exec(d), ref = /\/Font\s+(\d+)\s+\d+\s+R/.exec(d);
          var src = block ? block[1] : (ref && byId[ref[1]] ? byId[ref[1]].dict : "");
          var re = /\/([^\s\/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g, m;
          while ((m = re.exec(src))) {
            var fo = byId[m[2]];
            fonts[m[1]] = { cmap: cmaps[m[2]] || null, composite: !!(fo && /\/Type0\b/.test(fo.dict)) };
          }
          return fonts;
        }
        var jobs = [];
        all.forEach(function (o) {
          if (/\/Type\s*\/Page(?![s\w])/.test(o.dict)) {
            var one = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(o.dict), many = /\/Contents\s*\[([^\]]*)\]/.exec(o.dict);
            var ids = many ? (many[1].match(/\d+\s+\d+\s+R/g) || []).map(function (r) { return Number(r.split(/\s+/)[0]); }) : (one ? [Number(one[1])] : []);
            // /Contents may point to an array object.
            if (ids.length === 1 && byId[ids[0]] && byId[ids[0]].raw === null) { ids = (byId[ids[0]].dict.match(/\d+\s+\d+\s+R/g) || []).map(function (r) { return Number(r.split(/\s+/)[0]); }); }
            jobs.push({ ids: ids, fonts: fontsOf(o.dict, 0) });
          } else if (o.raw !== null && /\/Subtype\s*\/Form\b/.test(o.dict)) {
            jobs.push({ ids: [o.id], fonts: fontsOf(o.dict, 6) });
          }
        });
        var out = [];
        return jobs.reduce(function (p, j) {
          return p.then(function () {
            return Promise.all(j.ids.map(function (id) { return byId[id] ? decode(byId[id]) : ""; })).then(function (parts) {
              readText(parts.join("\n"), j.fonts, out); out.push(" ");
            });
          });
        }, Promise.resolve()).then(function () { return out.join("").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CHARS); });
      });
    }).catch(function () { return ""; });
  }
  root.apexPdfText = apexPdfText;
  if (typeof module !== "undefined" && module.exports) { module.exports = apexPdfText; }
})(typeof window !== "undefined" ? window : globalThis);
