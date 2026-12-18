const fs = require("fs");
const path = require("path");
const { loadWorkbook, DATA_DIR } = require("./sheets");

// ---- Settings you may need to change -------------------------------------
// The Excel file goes in the data folder:  data/scurve_Quickchart.xlsx
const OUTPUT_FILE = path.join(DATA_DIR, "scurve-data.json");

// The sheet with the CURRENT baseline (it also holds the actual progress).
// When a new baseline sheet is made later, change this name (and the number below).
const SHEET_NAME = "S-Curve Baseline4 Dec26-Mar27";
const CURRENT_BASELINE = 4;                 // reads the row "Baseline #4 % Accu."

// Optional: the sheet of the previous baseline, so its history stays on the chart.
// If this sheet is not found, the old baseline is simply left out.
const PREVIOUS_SHEET_NAME = "S-Curve Baseline2 July-Nov 26";
const PREVIOUS_BASELINE = 2;                // reads the row "Baseline #2 % Accu."
// ---------------------------------------------------------------------------

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

// Reads a cell's real value, including the result of formula cells
function rawValue(cell) {
  let v = cell.value;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    if ("result" in v) v = v.result;
    else if (Array.isArray(v.richText)) v = v.richText.map(t => t.text).join("");
    else if ("text" in v) v = v.text;
  }
  return v;
}

function cellText(cell) {
  const v = rawValue(cell);
  if (v === null || v === undefined || v instanceof Date) return "";
  if (typeof v === "object") return "";
  return String(v).trim();
}

// Returns a number, or null if the cell is empty or not a number
function cellNumber(cell) {
  const v = rawValue(cell);
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") {
    const text = v.trim();
    const n = parseFloat(text.replace("%", ""));
    if (!Number.isFinite(n)) return null;
    return text.includes("%") ? n / 100 : n;
  }
  if (typeof v !== "number") return null;
  return Number.isFinite(v) ? v : null;
}

const round6 = v => (v === null ? null : Math.round(v * 1e6) / 1e6);

// Finds a row by the label written in column A (null if there is none)
function findRow(sheet, label) {
  const wanted = label.toLowerCase();
  for (let r = 1; r <= sheet.rowCount; r++) {
    if (cellText(sheet.getRow(r).getCell(1)).toLowerCase() === wanted) return r;
  }
  return null;
}

function mustFindRow(sheet, label) {
  const row = findRow(sheet, label);
  if (row === null) throw new Error(`Row labelled "${label}" not found in column A of sheet "${sheet.name}".`);
  return row;
}

// Lists the weekly columns of a sheet: month, week and year for every column
function weekColumns(sheet) {
  const monthRow = mustFindRow(sheet, "Month");
  const weekRow = mustFindRow(sheet, "Week");
  const columns = [];
  let year = null;
  let previousMonth = null;

  for (let col = 2; col <= sheet.columnCount; col++) {
    const monthText = cellText(sheet.getRow(monthRow).getCell(col));
    const weekText = cellText(sheet.getRow(weekRow).getCell(col));
    if (!monthText || !weekText) continue;

    const monthIndex = MONTH_NAMES.findIndex(m =>
      m.toLowerCase().startsWith(monthText.slice(0, 3).toLowerCase())
    );
    const weekMatch = weekText.match(/\d+/);
    if (monthIndex < 0 || !weekMatch) continue;

    // Year: row 1 holds the year where a new year starts (e.g. 2025, 2026, 2027).
    // If the month goes back from December to January, the year moves on.
    const yearNumber = parseInt(cellText(sheet.getRow(1).getCell(col)), 10);
    if (Number.isFinite(yearNumber) && yearNumber > 2000) year = yearNumber;
    else if (year !== null && previousMonth !== null && monthIndex < previousMonth) year += 1;
    previousMonth = monthIndex;

    if (year === null) throw new Error(`No year found in row 1 of sheet "${sheet.name}" (expected something like 2025 in the first column).`);
    columns.push({ col, monthIndex, year, week: Number(weekMatch[0]) });
  }
  return columns;
}

const weekKey = c => `${c.year}|${c.monthIndex}|${c.week}`;

async function generateScurve() {
  console.log("Converting S-curve workbook to JSON...");

  const workbook = await loadWorkbook("scurve");
  if (!workbook) throw new Error("S-curve source not found. Put scurve_Quickchart.xlsx in the data folder.");

  const sheet = workbook.getWorksheet(SHEET_NAME);
  if (!sheet) throw new Error(`Worksheet "${SHEET_NAME}" not found.`);

  const planWeeklyRow = mustFindRow(sheet, "Planned Weekly");
  const actualWeeklyRow = mustFindRow(sheet, "Actual Weekly");
  const baseline1Row = mustFindRow(sheet, "Baseline % Accu.");
  const currentRow = mustFindRow(sheet, `Baseline #${CURRENT_BASELINE} % Accu.`);
  const actualCumRow = mustFindRow(sheet, "Actual Accu.");

  // Previous baseline (history only). Matched to the current sheet by year, month and week.
  const previousByWeek = new Map();
  const previousSheet = workbook.getWorksheet(PREVIOUS_SHEET_NAME);
  const previousRow = previousSheet ? findRow(previousSheet, `Baseline #${PREVIOUS_BASELINE} % Accu.`) : null;
  if (previousSheet && previousRow !== null) {
    for (const c of weekColumns(previousSheet)) {
      previousByWeek.set(weekKey(c), round6(cellNumber(previousSheet.getRow(previousRow).getCell(c.col))));
    }
  } else {
    console.log(`Note: previous baseline #${PREVIOUS_BASELINE} not found, so it is left out of the chart.`);
  }

  const weeks = [];
  for (const c of weekColumns(sheet)) {
    const get = rowNum => round6(cellNumber(sheet.getRow(rowNum).getCell(c.col)));

    const planWeekly = get(planWeeklyRow);
    const actualWeekly = get(actualWeeklyRow);
    const baseline1Cum = get(baseline1Row);
    const baseline2Cum = previousByWeek.has(weekKey(c)) ? previousByWeek.get(weekKey(c)) : null;
    const baseline4Cum = get(currentRow);
    const actualCum = get(actualCumRow);

    // The plan used for comparison: the current baseline when it exists for that week,
    // otherwise the previous one, otherwise the original (Baseline #1).
    const planCum = baseline4Cum !== null ? baseline4Cum : baseline2Cum !== null ? baseline2Cum : baseline1Cum;
    // Positive = behind plan, negative = ahead (same sign as the Excel "Variance" row)
    const gapPP =
      planCum !== null && actualCum !== null
        ? Math.round((planCum - actualCum) * 100000) / 1000
        : null;

    const monthName = MONTH_NAMES[c.monthIndex];
    weeks.push({
      label: `${monthName.slice(0, 3)} W${c.week}`,
      title: `${monthName} ${c.year}, Week ${c.week}`,
      month: monthName,
      year: c.year,
      week: c.week,
      planWeekly,
      actualWeekly,
      baseline1Cum,
      baseline2Cum,
      baseline4Cum,
      actualCum,
      planCum,
      gapPP
    });
  }

  if (!weeks.length) throw new Error("No weekly columns found (check the Month and Week rows).");

  let latestIndex = -1;
  weeks.forEach((w, i) => { if (w.actualCum !== null) latestIndex = i; });
  if (latestIndex < 0) throw new Error('No actual progress found in the "Actual Accu." row.');

  // First week of the current baseline
  const windowStart = Math.max(0, weeks.findIndex(w => w.baseline4Cum !== null));

  const data = { sheet: SHEET_NAME, baseline: CURRENT_BASELINE, latestIndex, windowStart, weeks };
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data), "utf8");

  console.log("S-curve conversion successful!");
  console.log("Weeks:", weeks.length);
  console.log("Current baseline starts:", weeks[windowStart].title);
  console.log("Latest actual week:", weeks[latestIndex].title);
  console.log("Output:", OUTPUT_FILE);
}

module.exports = { generateScurve };

// Lets you also run it alone:  node scripts/generate-scurve.js
if (require.main === module) {
  generateScurve().catch(error => {
    console.error("S-curve conversion failed:", error);
    process.exitCode = 1;
  });
}
