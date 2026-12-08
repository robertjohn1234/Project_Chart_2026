// Grounding single line diagram (EGC + AGC), built from the "Grounding & Automation" rows.
// The same function is copied into the Apps Script live SLD (LiveSLD.gs), so keep it plain JavaScript.
//
// Picture (like drawing SLWI-RMECR1-EG-10009):
//   PRIMARY GROUND (continuous ground grid)
//     └ EGC / AGC BUS (tap to primary ground)
//         └ next bus in the chain (bus-to-bus tie cable) …
//         each bus lists its grounded equipment (PE / FE cable from the equipment to the bus)
//   BONDED TO METAL FRAME
//     └ one group per MPP / location, listing the equipment bonded there
//
// rows: [{ tag, type, from, to, loc, zone, l, tf, tt, status, desc }]
// result: { cables, nodes: [{ id, label, p, a, in, also, ld, lc, agg?, virtual?, kind }] }
function buildGrounding(rows) {
  var PRIMARY = "PRIMARY GROUND", FRAME = "__FRAME", UNTIED = "__UNTIED";
  var clean = function (s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim(); };
  function key(name) {
    var t = clean(name).toUpperCase().replace(/^TO\s+/, "");
    if (/PRIMARY\s*GROUND/.test(t)) return PRIMARY;
    if (/METAL\s*FRAME/.test(t)) return FRAME;
    var m = t.replace(/BUSBAR/g, "BUS").replace(/\s+/g, "").match(/^(EGC|AGC)BUS-?(\d+[A-Z]?)$/);
    return m ? m[1] + " BUS-" + m[2] : null;          // null = equipment, not a bus
  }
  var areaOf = function (z) { z = String(z || "").toUpperCase(); return /RML/.test(z) ? "RML" : /FIN/.test(z) ? "FIN" : /CBD/.test(z) ? "CBD" : "MV/ECR"; };
  var natural = function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); };

  var cables = rows.filter(function (r) {
    var ty = clean(r.type).toUpperCase();
    return (ty === "EGC" || ty === "AGC") && clean(r.tag) && (!clean(r.status) || clean(r.status).toUpperCase() === "ACTIVE");
  });

  var nodes = {}, edges = {}, zones = {};
  function node(id, label, extra) {
    if (!nodes[id]) nodes[id] = Object.assign({ id: id, label: label, p: null, a: "MV/ECR", in: [], also: [], ld: [0, 0, 0, 0], lc: [], kind: "bus" }, extra || {});
    return nodes[id];
  }
  function vote(id, z) { var m = zones[id] || (zones[id] = {}); var a = areaOf(z); m[a] = (m[a] || 0) + 1; }
  function addLoad(n, c) {
    n.lc.push(c); n.ld[0]++; n.ld[1] += c.l ? 1 : 0; n.ld[2] += c.l && c.tf && c.tt ? 1 : 0;
  }
  node(PRIMARY, "Primary ground grid", { kind: "root" });

  cables.forEach(function (r) {
    var kf = key(r.from), kt = key(r.to);
    var base = { t: clean(r.tag), l: !!r.l, tf: !!r.tf, tt: !!r.tt, e: false, d: clean(r.desc), ty: clean(r.type).toUpperCase() };
    var linkF = kf && kf !== FRAME, linkT = kt && kt !== FRAME;
    if (linkF && linkT) {                                   // bus ↔ bus, bus → primary ground
      if (kf !== PRIMARY) { node(kf, kf); vote(kf, r.zone); }
      if (kt !== PRIMARY) { node(kt, kt); vote(kt, r.zone); }
      var c1 = Object.assign({ f: clean(r.from), to: clean(r.to) }, base);
      (edges[kf] = edges[kf] || []).push({ o: kt, c: c1 });
      (edges[kt] = edges[kt] || []).push({ o: kf, c: c1 });
    } else if (linkT || linkF) {                            // equipment → bus
      var b = linkT ? kt : kf, eq = linkT ? clean(r.from) : clean(r.to);
      var nb = b === PRIMARY ? nodes[PRIMARY] : node(b, b);
      if (b !== PRIMARY) vote(b, r.zone);
      addLoad(nb, Object.assign({ f: b, to: eq || "(no name)" }, base));
    } else if (kt === FRAME || kf === FRAME) {              // bonded to metal frame, grouped by MPP / location
      var loc = clean(r.loc) && clean(r.loc) !== "-" ? clean(r.loc) : "(no MPP / location)";
      var fr = node(FRAME, "Bonded to metal frame", { kind: "root" });
      var g = node("FRAME|" + loc, loc, { p: FRAME, agg: true, kind: "frame", a: areaOf(r.zone) });
      addLoad(g, Object.assign({ f: "Metal frame", to: kt === FRAME ? clean(r.from) : clean(r.to) }, base));
      void fr;
    }
  });

  // tree: walk the bus chains out from the primary ground
  var seen = {}; seen[PRIMARY] = true;
  function walk(start) {
    var q = [start];
    while (q.length) {
      var x = q.shift();
      (edges[x] || []).slice().sort(function (a, b) { return natural(a.o, b.o); }).forEach(function (e) {
        if (!seen[e.o]) { seen[e.o] = true; nodes[e.o].p = x; q.push(e.o); }
      });
    }
  }
  walk(PRIMARY);
  var rest = Object.keys(nodes).filter(function (k) { return nodes[k].kind === "bus" && !seen[k]; }).sort(natural);
  if (rest.length) {
    node(UNTIED, "Not tied to the primary ground in the list", { virtual: true });
    rest.forEach(function (k) { if (!seen[k]) { seen[k] = true; nodes[k].p = UNTIED; walk(k); } });
  }
  // the cable(s) to the parent = "in"; any other tie = "also"
  Object.keys(nodes).forEach(function (k) {
    var n = nodes[k];
    if (n.kind !== "bus" || !n.p || n.p === UNTIED) return;
    (edges[k] || []).forEach(function (e) {
      if (e.o === n.p) n.in.push(e.c);
      else if (nodes[e.o] && nodes[e.o].p !== k) n.also.push({ from: e.o === PRIMARY ? "Primary ground grid" : e.o, c: [e.c] });
    });
    var z = zones[k]; if (z) n.a = Object.keys(z).sort(function (a, b) { return z[b] - z[a]; })[0];
  });
  // merge "also" entries per other end
  Object.keys(nodes).forEach(function (k) {
    var m = {}, out = [];
    nodes[k].also.forEach(function (a) { if (!m[a.from]) { m[a.from] = { from: a.from, c: [] }; out.push(m[a.from]); } m[a.from].c = m[a.from].c.concat(a.c); });
    nodes[k].also = out;
    nodes[k].lc.sort(function (x, y) { return natural(x.to, y.to); });
  });
  var list = Object.keys(nodes).map(function (k) { return nodes[k]; }).sort(function (a, b) {
    var r = { root: 0, bus: 1, frame: 2 };
    return (r[a.kind] || 1) - (r[b.kind] || 1) || natural(a.label, b.label);
  });
  list.forEach(function (n) { if (!n.lc.length) delete n.lc; });
  return { cables: cables.length, nodes: list, system: "ground" };
}

if (typeof module !== "undefined") module.exports = { buildGrounding: buildGrounding };
