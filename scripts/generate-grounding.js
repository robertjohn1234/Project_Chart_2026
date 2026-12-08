// Grounding single line diagram (EGC + AGC) for the SLD page's "Grounding" view.
// Reads the "Grounding & Automation" tab (published CSV, source "ground" in sheets.js) and writes data/grounding-data.json.
// The tree itself is built by grounding-model.js (the same code runs in the Apps Script live SLD).
//
// Columns are found by their header names (row with "TAG NO."):
//   TAG NO., TYPE, FROM, TO, MPP / LOCATION, ZONE, LAID, TERM. FROM, TERM. TO, STATUS, DESCRIPTION (schedule)
// Only TYPE = EGC / AGC and STATUS = Active are drawn.

const fs = require("fs");
const path = require("path");
const { loadWorkbook, DATA_DIR } = require("./sheets");
const { buildGrounding } = require("./grounding-model");

const OUTPUT_FILE = path.join(DATA_DIR, "grounding-data.json");
const TAB = "Grounding & Automation";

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

function todayText() {
  return new Date().toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Manila" });
}

async function generateGrounding() {
  try {
    await build();
  } catch (error) {
    // keep a small file so the page can say what is missing instead of failing to load
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify({ setup: true, system: "ground", error: error.message, nodes: [] }), "utf8");
    throw error;
  }
}

async function build() {
  console.log("Reading the grounding diagram data...");
  const workbook = await loadWorkbook("ground");
  const sheet = workbook && workbook.getWorksheet(TAB);
  if (!sheet) {
    console.log(`Grounding diagram: tab "${TAB}" is not linked yet (sheets.js, source "ground") – skipped.`);
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify({ setup: true, system: "ground", nodes: [] }), "utf8");
    return;
  }
  let headerRow = 0, C = {};
  for (let r = 1; r <= Math.min(12, sheet.rowCount) && !headerRow; r++) {
    const keys = {};
    sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, c) => { const k = headerKey(text(cell)); if (k && !(k in keys)) keys[k] = c; });
    if (keys["TAG NO."] || keys["TAG NO"]) { headerRow = r; C = keys; }
  }
  if (!headerRow) throw new Error(`tab "${TAB}": header row with TAG NO. not found`);
  const col = (...names) => { for (const n of names) if (C[n]) return C[n]; return 0; };
  const K = {
    tag: col("TAG NO.", "TAG NO"), type: col("TYPE"), from: col("FROM"), to: col("TO"), loc: col("MPP / LOCATION", "LOCATION"),
    zone: col("ZONE"), l: col("LAID"), tf: col("TERM. FROM", "TERMINATION (FROM)"), tt: col("TERM. TO", "TERMINATION (TO)"),
    status: col("STATUS"), desc: col("DESCRIPTION (SCHEDULE)", "DESCRIPTION")
  };
  const missing = ["tag", "type", "from", "to", "l", "tf", "tt"].filter(k => !K[k]);
  if (missing.length) throw new Error(`tab "${TAB}": column(s) ${missing.join(", ")} not found`);

  const rows = [];
  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const g = k => (K[k] ? text(row.getCell(K[k])) : "");
    if (!g("tag")) continue;
    rows.push({ tag: g("tag"), type: g("type"), from: g("from"), to: g("to"), loc: g("loc"), zone: g("zone"),
      l: isTrue(row.getCell(K.l)), tf: isTrue(row.getCell(K.tf)), tt: isTrue(row.getCell(K.tt)), status: g("status"), desc: g("desc") });
  }
  const data = buildGrounding(rows);
  data.asof = todayText();
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data), "utf8");
  console.log(`Grounding diagram: ${data.cables} EGC / AGC cables, ${data.nodes.length} buses and groups.`);
}

module.exports = { generateGrounding };

if (require.main === module) {
  generateGrounding().catch(error => {
    console.error("Grounding diagram conversion failed:", error);
    process.exitCode = 1;
  });
}
