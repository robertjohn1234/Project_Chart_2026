// Builds data/sld-data.json for the Single Line Diagram page (public/sld.html).
//
// SOURCE: the "SLD Data" tab of the Google Sheet (published to the web as CSV, link in scripts/sheets.js).
//   That tab only copies the MV and Mill LV cables out of Cable Update (see the setup notes in sld.html / chat).
//   Columns are found by their header names, so their order does not matter:
//   CABLE TAG, CABLE LAYING, FROM, TERMINATION (from), TO, TERMINATION (to), GROUP, ZONE, STATUS, ENERGIZED (optional)
//
// HOW THE DIAGRAM IS MADE
//   - A "panel" is any name that has at least one outgoing cable (it appears in FROM).
//   - A cable between two panels is a feeder (a line in the diagram).
//   - A cable to a name that never feeds anything (motor, device, light...) is a "load" of its panel.
//   - The tree starts at the Substation; each panel hangs under the first feeder found from the top.
//     Other feeders into the same panel are listed as "Also fed from".
//   - Boards with no feeder from the Substation chain are grouped under "No feeder from Substation in list".
const fs = require("fs");
const path = require("path");
const { loadWorkbook, DATA_DIR } = require("./sheets");

const OUTPUT_FILE = path.join(DATA_DIR, "sld-data.json");
const TAB = "SLD Data";
const GROUPS = ["MV", "MILL LV"];       // groups drawn (upper case)
const ROOT = "SUBSTATION";              // top of the diagram (FROM name, any spelling of case)
const UNLINKED = "__UNLINKED";

function rawValue(cell) {
  let v = cell.value;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if ("result" in v) v = v.result;
    else if (Array.isArray(v.richText)) v = v.richText.map(t => t.text).join("");
    else if ("text" in v) v = v.text;
  }
  return v;
}
const text = cell => {
  const v = rawValue(cell);
  return v === null || v === undefined || typeof v === "object" ? "" : String(v).trim();
};
const isTrue = cell => {
  const v = rawValue(cell);
  return v === true || String(v).trim().toUpperCase() === "TRUE";
};
const headerKey = s => String(s || "").toUpperCase().replace(/\s+/g, " ").trim();

// Same panel written differently must become one box:
//   MVSG-2.1 / MVSG2.2  -> MVSG-2 (cubicles of one switchgear; the cubicle numbers are kept in node.cub)
//   ECR1-TR03-STAR / -DELTA -> ECR1-TR03 (two windings of one transformer)
//   RML+SB.D.01 / RML+SBD01 -> RML+SBD01 (dots and spaces ignored)
function panelKey(name) {
  let t = String(name || "").trim().toUpperCase();
  const m = t.match(/^MVSG-?(\d+)\.(\d+)$/);
  if (m) return "MVSG-" + m[1];
  t = t.replace(/-(STAR|DELTA)$/, "");
  return t.replace(/[.\s]/g, "");
}
function panelLabel(name) {
  const t = String(name || "").trim();
  const m = t.match(/^MVSG-?(\d+)\.(\d+)$/i);
  if (m) return "MVSG-" + m[1];
  return t.replace(/-(STAR|DELTA)$/i, "");
}
// cubicle number of a switchgear name: "MVSG2.5" / "MVSG-2.5" -> "2.5", anything else -> null
function cubicleOf(name) {
  const m = String(name || "").trim().toUpperCase().match(/^MVSG-?(\d+)\.(\d+)$/);
  return m ? m[1] + "." + m[2] : null;
}
// ZONE text → short area name; route descriptions ("Substation to ECR1", "ECR1 to ECR2, …") are not an area
function zoneName(z) {
  z = String(z || "").replace(/\s+/g, " ").trim();
  const m = z.match(/^Zone\s*\d+\s*-\s*(.+)$/i);
  if (m) return m[1].trim().toUpperCase();
  if (!z || /\bto\b/i.test(z) || /^unassigned$/i.test(z)) return "";
  return z;
}
const bestVote = m => (m ? Object.keys(m).sort((a, b) => m[b] - m[a])[0] : "");
function areaOf(key) {
  if (key.startsWith("RML+") || key.startsWith("RL+")) return "RML";
  if (key.startsWith("CBD+")) return "CBD";
  if (key.startsWith("FIN+")) return "FIN";
  return "MV/ECR";
}

// Equipment documents: the "Equipment Docs" tab (written by EquipmentDocs.gs in the Google Sheet).
// One row per file, or one empty row per document folder that has no file yet.
// Result: { docsAsof, docs: { KEY: { label, type, folder, groups: [{ name, req, folder, files: [{ n, d, u }] }] } } }
async function readDocs() {
  const workbook = await loadWorkbook("docs");
  const sheet = workbook && workbook.getWorksheet("Equipment Docs");
  if (!sheet) return null;
  const keys = {};
  sheet.getRow(1).eachCell({ includeEmpty: false }, (cell, c) => { keys[headerKey(text(cell))] = c; });
  const need = ["KEY", "DOCUMENT", "FILE NAME"].filter(k => !keys[k]);
  if (need.length) throw new Error(`tab "Equipment Docs": column(s) ${need.join(", ")} not found`);
  const get = (row, k) => (keys[k] ? text(row.getCell(keys[k])) : "");
  const docs = {};
  let docsAsof = "";
  sheet.getRow(1).eachCell({ includeEmpty: false }, cell => { const t = text(cell); if (/^Refreshed /.test(t)) docsAsof = t.replace(/^Refreshed\s+/, "").replace(/\s+–.*$/, ""); });
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r), key = get(row, "KEY").toUpperCase();
    if (!key) continue;
    const eq = docs[key] || (docs[key] = { label: get(row, "EQUIPMENT") || key, type: get(row, "TYPE"), folder: get(row, "EQUIPMENT FOLDER"), groups: [] });
    const name = get(row, "DOCUMENT") || "Other";
    let g = eq.groups.find(x => x.name === name);
    if (!g) eq.groups.push(g = { name, req: get(row, "REQUIRED").toUpperCase() === "YES", folder: get(row, "FOLDER LINK"), files: [] });
    const file = get(row, "FILE NAME");
    if (file) g.files.push({ n: file, d: get(row, "UPDATED"), u: get(row, "FILE LINK") });
  }
  const n = Object.keys(docs).length;
  console.log(`Equipment documents: ${n} equipment.`);
  return n ? { docsAsof, docs } : null;
}

function writeOut(data) {
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data), "utf8");
}

async function generateSld() {
  console.log("Reading the single line diagram data...");
  const workbook = await loadWorkbook("cable");
  const sheet = workbook && workbook.getWorksheet(TAB);
  if (!sheet) {
    console.log(`Tab "${TAB}" not linked in scripts/sheets.js yet, single line diagram skipped.`);
    if (!fs.existsSync(OUTPUT_FILE)) writeOut({ setup: true, nodes: [] });
    return;
  }

  // header row = first row that has "CABLE TAG"
  let headRow = 0, H = {};
  for (let r = 1; r <= Math.min(10, sheet.rowCount); r++) {
    const keys = {};
    sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => { const k = headerKey(text(cell)); if (k && !(k in keys)) keys[k] = c; });
    if ("CABLE TAG" in keys) { headRow = r; H = keys; break; }
  }
  const col = (...names) => { for (const n of names) if (H[n]) return H[n]; return 0; };
  const zoneVotes = new Map();
  const C = {
    tag: col("CABLE TAG"), laid: col("CABLE LAYING", "LAID"), from: col("FROM"), tf: col("TERMINATION (FROM)", "TERM. FROM"),
    to: col("TO"), tt: col("TERMINATION (TO)", "TERM. TO"), group: col("GROUP"), status: col("STATUS"), energized: col("ENERGIZED"), zone: col("ZONE")
  };
  const missing = Object.entries(C).filter(([k, v]) => !v && k !== "energized").map(([k]) => k);
  if (!headRow || missing.length) {
    throw new Error(`Tab "${TAB}": header row not found or columns missing (${missing.join(", ") || "CABLE TAG"}).`);
  }

  // read the cables
  const cables = [];
  for (let r = headRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const tag = text(row.getCell(C.tag));
    if (!tag) continue;
    const group = text(row.getCell(C.group)).toUpperCase();
    const status = text(row.getCell(C.status)).toUpperCase();
    if (!GROUPS.includes(group) || (status && status !== "ACTIVE")) continue;
    const from = text(row.getCell(C.from)), to = text(row.getCell(C.to));
    if (!from || !to) continue;
    cables.push({
      t: tag, f: from, to, l: isTrue(row.getCell(C.laid)), tf: isTrue(row.getCell(C.tf)), tt: isTrue(row.getCell(C.tt)),
      e: C.energized ? isTrue(row.getCell(C.energized)) : false
    });
    // area of a panel = the ZONE most of its outgoing cables carry (Zone1 - RML → RML, ECR1, ECR RollShop, RM…)
    const z = zoneName(C.zone ? text(row.getCell(C.zone)) : "");
    if (z) { const k = panelKey(from), m = zoneVotes.get(k) || {}; m[z] = (m[z] || 0) + 1; zoneVotes.set(k, m); }
  }

  // panels, feeders and loads
  const panels = new Set(cables.map(c => panelKey(c.f)));
  const labels = new Map();
  const vote = (key, name) => {
    if (!labels.has(key)) labels.set(key, new Map());
    const m = labels.get(key), l = panelLabel(name);
    m.set(l, (m.get(l) || 0) + 1);
  };
  const feeders = new Map();   // "A|B" -> cables
  const loads = new Map();     // key -> [count, laid, terminated both ends, energized]
  const loadList = new Map();  // key -> the load cables themselves (motors, cranes, devices…), drawn under the panel
  for (const c of cables) {
    const a = panelKey(c.f), b = panelKey(c.to);
    vote(a, c.f);
    if (panels.has(b)) {
      vote(b, c.to);
      const k = a + "|" + b;
      if (!feeders.has(k)) feeders.set(k, []);
      feeders.get(k).push(c);
    } else {
      const L = loads.get(a) || [0, 0, 0, 0];
      L[0]++; L[1] += c.l ? 1 : 0; L[2] += c.tf && c.tt ? 1 : 0; L[3] += c.e ? 1 : 0;
      loads.set(a, L);
      if (!loadList.has(a)) loadList.set(a, []);
      loadList.get(a).push(c);
    }
  }
  const kids = new Map();
  for (const k of feeders.keys()) {
    const [a, b] = k.split("|");
    if (a === b) continue;
    if (!kids.has(a)) kids.set(a, []);
    kids.get(a).push(b);
  }
  const natural = (x, y) => x.localeCompare(y, undefined, { numeric: true });
  for (const list of kids.values()) list.sort(natural);

  // first feeder from the top = the parent
  const parent = new Map(), seen = new Set();
  const walk = start => {
    const queue = [start];
    while (queue.length) {
      const x = queue.shift();
      for (const y of kids.get(x) || []) if (!seen.has(y)) { seen.add(y); parent.set(y, x); queue.push(y); }
    }
  };
  const rootKey = [...panels].find(k => k === ROOT);
  if (rootKey) { seen.add(rootKey); walk(rootKey); }
  // standby sources (gensets): not part of the Substation chain on purpose. They are drawn beside the
  // panel they feed (node.gens) instead of under "No feeder from Substation".
  const GEN = /GENSET|GENERATOR|^DG\d*$|DIESEL/;
  const gens = [...panels].filter(k => !seen.has(k) && GEN.test(k));
  for (const g of gens) seen.add(g);
  for (const g of gens) walk(g);      // a board fed ONLY by the genset still gets a place (under it, if nothing else)
  // boards not reached: the ones nobody else in that group feeds become the tops of "unlinked" branches
  const rest = [...panels].filter(k => !seen.has(k)).sort(natural);
  const fedByRest = new Set(rest.flatMap(k => kids.get(k) || []));
  for (const k of rest) if (!fedByRest.has(k) && !seen.has(k)) { seen.add(k); parent.set(k, UNLINKED); walk(k); }
  for (const k of rest) if (!seen.has(k)) { seen.add(k); parent.set(k, UNLINKED); walk(k); }   // closed loops

  const best = key => {
    const m = labels.get(key);
    if (!m) return key;
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  // switchgear cubicles: every MVSG cable keeps its cubicle number (in = incomer, out = outgoing feeder)
  const cubicles = new Map();   // board key -> [{no, dir, other, ok, c}]
  const addCub = (key, item) => { if (!cubicles.has(key)) cubicles.set(key, []); cubicles.get(key).push(item); };
  for (const c of cables) {
    const nf = cubicleOf(c.f), nt = cubicleOf(c.to);
    const kf = panelKey(c.f), kt = panelKey(c.to);
    if (nf) addCub(kf, { no: nf, dir: "out", other: cubicleOf(c.to) ? "MVSG-" + cubicleOf(c.to) : panels.has(kt) ? best(kt) : c.to, ok: panels.has(kt) ? kt : null, c });
    if (nt) addCub(kt, { no: nt, dir: "in", other: nf ? "MVSG-" + nf : kf === rootKey ? "Substation" : panels.has(kf) ? best(kf) : c.f, ok: panels.has(kf) ? kf : null, c });
  }
  for (const list of cubicles.values()) {
    list.sort((a, b) => natural(a.no, b.no) || (a.dir === "in" ? -1 : 1));
    const count = new Map();
    for (const x of list) count.set(x.no, (count.get(x.no) || 0) + 1);
    for (const x of list) if (count.get(x.no) > 1) x.dup = true;   // same cubicle used twice: check FROM / TO
  }

  const isGen = new Set(gens);
  const nodes = [...panels].filter(k => !isGen.has(k)).sort(natural).map(k => {
    let p = parent.get(k) || null;
    if (p && isGen.has(p)) p = null;           // fed only by a genset: shown as its own top with the genset beside it
    const fromKeys = [...feeders.keys()].filter(f => f.endsWith("|" + k)).map(f => f.split("|")[0]);
    const also = fromKeys.filter(a => a !== p && !isGen.has(a)).map(a => ({ from: best(a), c: feeders.get(a + "|" + k) }));
    const gs = fromKeys.filter(a => isGen.has(a)).map(a => ({ id: a, label: best(a), c: feeders.get(a + "|" + k) }));
    return { id: k, label: k === rootKey ? "Substation" : best(k), p, a: areaOf(k), z: k === rootKey ? "Substation" : bestVote(zoneVotes.get(k)), in: p ? feeders.get(p + "|" + k) || [] : [], also, ld: loads.get(k) || [0, 0, 0, 0], ...(cubicles.has(k) ? { cub: cubicles.get(k) } : {}),
      ...(loadList.has(k) && !cubicles.has(k) ? { lc: loadList.get(k).sort((x, y) => natural(x.to, y.to)) } : {}),
      ...(gs.length ? { gens: gs } : {}) };
  });
  if (rest.length) nodes.push({ id: UNLINKED, label: "No feeder from Substation in list", p: null, a: "MV/ECR", in: [], also: [], ld: [0, 0, 0, 0], virtual: true });

  const tz = "Asia/Manila";
  const asof = new Date().toLocaleString("en-GB", { timeZone: tz, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  let docs = null;
  try { docs = await readDocs(); }
  catch (error) { console.warn("Equipment documents skipped: " + error.message); }
  writeOut({ asof, energizedColumn: !!C.energized, cables: cables.length, nodes, ...(docs || {}) });
  console.log(`Single line diagram: ${nodes.length} panels, ${cables.length} cables` + (C.energized ? "" : " (no ENERGIZED column yet)"));
}

module.exports = { generateSld, panelKey };

if (require.main === module) {
  generateSld().catch(error => {
    console.error("Single line diagram conversion failed:", error);
    process.exitCode = 1;
  });
}
