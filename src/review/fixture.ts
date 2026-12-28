// PROTOTYPE FIXTURE, in memory, wiped on restart.
// Bill review's slice A answers the BillReview seam from here: the comp's five bills (bench.html 568-598) and round 3's two
// bills of several pages, one copy per Claimant, and the nine commands moved in from the comp rule for rule.
// Every name is a cartoon (Q9), every GSTIN starts with state code 00 (no state has it), every host is example.edu.
// It never answers in production: /bills/review is gated on demo sign-in (Q14).
import { randomUUID } from "node:crypto";
import type { Actor } from "@/src/books/core";
import { parseDateText, validIso } from "@/src/dates/dates";
import { formatRupees, type Money, parseAmount } from "@/src/money/money";
import type {
  ActResult,
  BillReview,
  BillSnap,
  Candidate,
  FieldKey,
  HistoryStep,
  Page,
  Place,
  Rect,
  Refusal,
  ReviewBill,
  ReviewCommand,
  ReviewField,
  UndoEntry,
  Word,
} from "./bill-review";
import { FIELD_KEYS, malformed, parseCommand } from "./bill-review";
import { asGstin, blockedReason, dateForms, figures, isMoney, paidMore, paise, reasonOnly, sameValue, stops } from "./state";

// ---------- pages as images: every text drawn at its own size, never stretched or squeezed (the comp sets no width) ----------

type Item =
  | { kind: "text"; id: string; t: string; x: number; y: number; s: number; box?: Rect; b?: boolean; i?: boolean; u?: boolean; c?: string; hand?: boolean }
  | { kind: "rule"; x: number; y: number; w: number; c?: string }
  | { kind: "paper"; x: number; y: number; w: number; h: number; bg: string };
type Opts = { b?: boolean; i?: boolean; u?: boolean; c?: string; hand?: boolean };
const T = (id: string, t: string, x: number, y: number, s: number, o: Opts = {}): Item => ({ kind: "text", id, t, x, y, s, ...o });
const BX = (id: string, t: string, box: Rect, s: number, o: Opts = {}): Item => ({ kind: "text", id, t, x: box[0], y: box[1], s, box, ...o });
const RL = (x: number, y: number, w: number, c?: string): Item => ({ kind: "rule", x, y, w, c });
const rowOf = (p: string, y: number, xs: number[], cells: string[], s: number, o: Opts = {}) => cells.map((t, i) => T(p + i, t, xs[i], y, s, o));

const PW = 1000; // every fixture page is 1000 px wide
const r2 = (n: number) => Math.round(n * 100) / 100;
// ponytail: a text's advance in em from a per-character class table, each class's mean advance in the system sans the
// page falls back to inside an <img> (no web font loads there). Swap for real metrics if the pages ever embed a font.
const EM: [RegExp, number][] = [[/[iljI.,:;'|! ]/, 0.23], [/[ftr()\/\-]/, 0.34], [/[mwMW]/, 0.85], [/[A-Z&%#@₹]/, 0.67], [/[0-9]/, 0.62], [/[a-z]/, 0.53]];
/** The width of a text in em, as drawn. */
export const emWidth = (t: string, b = false) => [...t].reduce((n, c) => n + (EM.find(([re]) => re.test(c))?.[1] ?? 0.7), 0) * (b ? 1.06 : 1);
/** A word's rectangle runs this much past its drawn width, so it holds the word in a wider face too. */
const SLACK = 1.12;
/** A text item's font size in px: its own, or smaller until it fits its box, as the comp's calibrate() shrinks it. */
const fontOf = (it: Extract<Item, { kind: "text" }>) => r2(Math.min(it.s * 10, it.box ? ((it.box[2] / 100) * PW) / emWidth(it.t, it.b) : Infinity));
/** A text item's rectangle in percent of its page: its box, or its drawn extent with slack. */
function rectOf(it: Extract<Item, { kind: "text" }>, h: number): Rect {
  if (it.box) return it.box;
  const fs = fontOf(it);
  return [it.x, it.y, r2(((emWidth(it.t, it.b) * SLACK * fs) / PW) * 100), r2(((fs * 1.2) / h) * 100)];
}
const escXml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function pageOf(number: number, items: readonly Item[], aspect: number, bg: string, textLayer: boolean, prefix: string): Page {
  const H = Math.round(PW / aspect);
  const X = (p: number) => r2((p / 100) * PW);
  const Y = (p: number) => r2((p / 100) * H);
  const out: string[] = [];
  const words: Word[] = [];
  for (const it of items) {
    if (it.kind === "paper") {
      out.push(`<rect x="${X(it.x)}" y="${Y(it.y)}" width="${X(it.w)}" height="${Y(it.h)}" fill="${it.bg}"/><rect x="${X(it.x)}" y="${Y(it.y)}" width="${X(it.w)}" height="${Y(it.h)}" fill="url(#sheen)"/>`);
      continue;
    }
    if (it.kind === "rule") {
      out.push(`<rect x="${X(it.x)}" y="${Y(it.y)}" width="${X(it.w)}" height="1.4" fill="${it.c ?? "#2a2a2a"}"/>`);
      continue;
    }
    const r = rectOf(it, H);
    const fs = fontOf(it);
    const base = it.box ? Y(r[1]) + Y(r[3]) / 2 + fs * 0.35 : Y(r[1]) + fs * 0.93;
    const attrs = [
      `x="${X(r[0])}"`,
      `y="${r2(base)}"`,
      `font-size="${r2(fs)}"`,
      `font-family="${it.hand ? "Caveat, cursive" : "Inter, ui-sans-serif, system-ui, sans-serif"}"`, // the comp's --paper-sans
      `fill="${it.c ?? "#1b1b1b"}"`,
      it.b ? 'font-weight="700"' : it.hand ? 'font-weight="500"' : "",
      it.i ? 'font-style="italic"' : "",
      it.u ? 'text-decoration="underline"' : "",
    ];
    out.push(`<text ${attrs.filter(Boolean).join(" ")}>${escXml(it.t)}</text>`);
    if (textLayer && !it.hand) words.push({ id: prefix + it.id, text: it.t, rect: r });
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${H}" viewBox="0 0 ${PW} ${H}"><defs><linearGradient id="sheen" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".3"/><stop offset="1" stop-color="#000" stop-opacity=".08"/></linearGradient></defs><rect width="100%" height="100%" fill="${bg}"/>${out.join("")}</svg>`;
  return { number, src: `data:image/svg+xml,${encodeURIComponent(svg)}`, width: PW, height: H, words: textLayer ? words : null };
}

// ---------- the comp's five bills, renamed (Q9) ----------

const A4 = 210 / 297;
const xs1 = [8, 12, 52, 62, 70, 82];
const duckburg = [
  BX("vendor", "DUCKBURG COMPONENTS PVT LTD", [8, 6, 42, 2.6], 2.6, { b: true }),
  T("addr", "Plot 41, 3rd Cross, Example Industrial Layout, Bengaluru 560000", 8, 9.4, 1.4),
  T("gstinL", "GSTIN:", 8, 11.4, 1.4),
  BX("gstin", "00AAKCD4821M1ZR", [15, 11.3, 13, 1.6], 1.4),
  T("doc", "TAX INVOICE", 70, 6, 2.2, { b: true }),
  T("noL", "Invoice No.", 62, 11, 1.4),
  BX("no", "DC/26-27/01847", [76, 10.9, 12, 1.6], 1.4, { b: true }),
  T("dateL", "Invoice Date", 62, 13.4, 1.4),
  BX("date", "14-Nov-2026", [76, 13.3, 9.2, 1.6], 1.4),
  T("poL", "Order Ref.", 62, 15.8, 1.4),
  T("po", "PO-7731", 76, 15.8, 1.4),
  T("billto", "Bill to: Makerspace, Monsters University, Bengaluru", 8, 19, 1.4),
  ...rowOf("th", 25, xs1, ["#", "Description", "HSN", "Qty", "Rate", "Amount"], 1.3, { b: true }),
  RL(8, 27, 84),
  ...rowOf("r1", 28.5, xs1, ["1", "TB6600 stepper driver", "8504", "4", "1,249.50", "4,998.00"], 1.4),
  ...rowOf("r2", 31.5, xs1, ["2", "24V 15A switching power supply", "8504", "1", "3,450.00", "3,450.00"], 1.4),
  ...rowOf("r3", 34.5, xs1, ["3", "NEMA 23 stepper motor 19 kg-cm", "8501", "3", "2,450.50", "7,351.50"], 1.4),
  RL(58, 44.5, 34),
  T("taxL", "Taxable value", 58, 46, 1.4),
  T("tax", "15,799.50", 82, 46, 1.4),
  T("cgL", "CGST 9%", 58, 48.6, 1.4),
  T("cg", "1,421.96", 82, 48.6, 1.4),
  T("sgL", "SGST 9%", 58, 51.2, 1.4),
  T("sg", "1,421.96", 82, 51.2, 1.4),
  T("totL", "Grand Total", 58, 56, 1.9, { b: true }),
  BX("total", "₹18,643.42", [79.5, 55.7, 12.5, 2.2], 1.9, { b: true }),
  T("words", "Rupees Eighteen Thousand Six Hundred Forty-Three and Forty-Two Paise Only", 8, 61, 1.3), // upright, as the comp draws it (font-synthesis: none)
  T("sign", "Authorised signatory", 70, 84, 1.3),
  T("foot", "This is a computer-generated invoice.", 8, 93, 1.2, { c: "#777" }),
];
const xs2 = [14, 52, 60, 72];
const townsville = [
  { kind: "paper", x: 9, y: 6, w: 82, h: 88, bg: "#F1ECDD" } as Item,
  BX("vendor", "TOWNSVILLE HARDWARE & TOOLS", [18, 9.8, 54, 3.8], 3.4, { b: true, c: "#7A1F1F" }),
  T("addr", "Shop 7, Old Market Road, Example Nagar, Bengaluru 560000", 18, 14.6, 1.7),
  T("doc", "CASH / CREDIT BILL", 36, 19, 2, { b: true, u: true }),
  T("noL", "Bill No.", 14, 25, 2),
  BX("no", "1482", [26, 24.7, 6.5, 2.8], 2.4, { b: true, c: "#B3261E" }),
  T("dateL", "Date", 62, 25, 2),
  BX("date", "06/11/2026", [70, 24.8, 12, 2.4], 2),
  ...rowOf("th", 32, xs2, ["Particulars", "Qty", "Rate", "Amount"], 1.8, { b: true }),
  RL(14, 35, 72),
  ...rowOf("r1", 37, xs2, ["M6 x 30 Allen bolts SS", "50", "6.00", "300.00"], 1.8),
  ...rowOf("r2", 41, xs2, ["Hacksaw frame 12 in", "2", "280.00", "560.00"], 1.8),
  ...rowOf("r3", 45, xs2, ["Epoxy adhesive 450 g", "3", "345.00", "1,035.00"], 1.8),
  ...rowOf("r4", 49, xs2, ["Cable ties 200 mm (pkt)", "3", "155.00", "465.00"], 1.8),
  RL(52, 60, 34),
  T("totL", "TOTAL", 52, 62, 2.6, { b: true }),
  BX("total", "2,360.00", [69.5, 61.6, 13.5, 3.2], 2.6, { b: true }),
  T("note", "Goods once sold will not be taken back.", 14, 80, 1.5),
  T("for", "For Townsville Hardware & Tools", 52, 87, 1.6),
];
const H = "#1B2A6B";
const endsville = [
  BX("vendor", "ENDSVILLE STATIONERS & XEROX", [12, 6.8, 59, 3.4], 3.2, { b: true, c: "#1F3A7A" }),
  T("addr", "Near Gate 2, College Road, Example Nagar, Bengaluru 560000", 12, 11.5, 1.7, { c: "#1F3A7A" }),
  T("noL", "No.", 12, 18, 2),
  T("dateL", "Date", 58, 18, 2),
  T("date", "13/11/26", 68, 16.8, 4, { hand: true, c: H }),
  ...[26, 30, 34, 38, 42, 46, 50, 54, 58, 62, 66].map((y) => RL(8, y, 84, "#D9D3C3")),
  T("h1", "A3 sheets 300gsm x 40", 14, 27, 3.6, { hand: true, c: H }),
  T("a1", "600", 78, 27, 3.6, { hand: true, c: H }),
  T("h2", "Lamination A3 x 10", 14, 35, 3.6, { hand: true, c: H }),
  T("a2", "350", 78, 35, 3.6, { hand: true, c: H }),
  T("h3", "Spiral binding x 2", 14, 43, 3.6, { hand: true, c: H }),
  T("a3", "80", 80, 43, 3.6, { hand: true, c: H }),
  T("h4", "Marker set", 14, 51, 3.6, { hand: true, c: H }),
  T("a4", "150", 78, 51, 3.6, { hand: true, c: H }),
  RL(56, 68, 36),
  T("totL", "Total", 56, 70, 4, { hand: true, c: H }),
  T("total", "1180/-", 72, 70, 4.4, { hand: true, c: H }),
  T("sign", "~~~", 62, 86, 4, { hand: true, c: H }),
];
const dexter = (p: 1 | 2) => {
  const two = p === 2;
  return [
    BX("vendor", "DEXTER ROBOTICS SUPPLY LLP", [8, 5.9, 44, 2.5], 2.4, { b: true }),
    T("addr", "Unit 12, Example Tech Park, Bengaluru 560000", 8, 9, 1.4),
    T("gstinL", "GSTIN", 8, 11.2, 1.4),
    BX("gstin", "00AAGFD7350Q1ZB", [15, 11.1, 13, 1.6], 1.4),
    T("doc", "Tax Invoice", 74, 6, 2.2, { b: true }),
    ...(two ? [T("refL", "Reference Number", 62, 10.6, 1.4), BX("ref", "8830015527", [78, 10.5, 8.6, 1.6], 1.4, { b: true })] : []),
    T("noL", "Invoice #", 62, 13, 1.4),
    BX("no", two ? "DRS-2611-0419" : "DRS-2611-0412", [78, 12.9, 11.2, 1.6], 1.4),
    T("dateL", "Dated", 62, 15.4, 1.4),
    BX("date", two ? "19 November 2026" : "17 November 2026", [78, 15.3, 12.4, 1.6], 1.4),
    T("billto", "Bill to: Makerspace, Monsters University, Bengaluru", 8, 19, 1.4),
    ...rowOf("th", 25, [8, 60, 70, 82], ["Item", "Qty", "Rate", "Amount"], 1.3, { b: true }),
    RL(8, 27, 84),
    ...rowOf("r1", 28.5, [8, 60, 70, 82], two ? ["MG996R servo motor", "6", "450.00", "2,700.00"] : ["Pico W microcontroller board", "10", "550.00", "5,500.00"], 1.4),
    RL(58, 40.5, 34),
    T("cgL", "CGST 9%", 58, 42, 1.4),
    T("cg", two ? "243.00" : "495.00", 82, 42, 1.4),
    T("sgL", "SGST 9%", 58, 44.6, 1.4),
    T("sg", two ? "243.00" : "495.00", 82, 44.6, 1.4),
    T("totL", "Total payable", 58, 50, 1.9, { b: true }),
    BX("total", two ? "₹3,186.00" : "₹6,490.00", [80.5, 49.7, 11.5, 2.2], 1.9, { b: true }),
    T("foot", `Page ${p} of 2`, 8, 93, 1.2, { c: "#777" }),
  ];
};

// ---------- round 3's bills of several pages ----------

const azX = [8, 12, 50, 60, 65, 75, 82];
const azRows = [
  ["1", "ESP32 DevKit V1 development board", "₹425.00", "4", "₹1,700.00", "18% IGST", "₹2,006.00"],
  ["2", "Jumper wire set, 120 pieces", "₹149.00", "3", "₹447.00", "18% IGST", "₹527.46"],
  ["3", "Breadboard, 830 tie points", "₹132.00", "5", "₹660.00", "18% IGST", "₹778.80"],
  ["", "Shipping Charges", "₹100.00", "", "₹100.00", "18% IGST", "₹118.00"],
];
const agrabah1 = [
  T("doc", "Tax Invoice/Bill of Supply/Cash Memo", 54, 5, 1.7, { b: true }),
  T("doc2", "(Original for Recipient)", 70.5, 7.6, 1.3),
  T("soldL", "Sold By :", 8, 12, 1.4, { b: true }),
  BX("vendor", "AGRABAH BAZAAR RETAIL PVT LTD", [8, 14.1, 36, 1.9], 1.5),
  T("addr", "Warehouse 9, Example Logistics Park, Bengaluru 560000", 8, 16.6, 1.3),
  T("billL", "Billing Address :", 70, 12, 1.4, { b: true }),
  T("bill1", "Makerspace, Monsters University", 66, 14.2, 1.3),
  T("bill2", "Bengaluru 560000", 76.5, 16.3, 1.3),
  T("gstinL", "GST Registration No:", 8, 21.5, 1.3, { b: true }),
  BX("gstin", "00AAHCA4321K1Z6", [26.5, 21.4, 13.5, 1.6], 1.3),
  T("ordL", "Order Number:", 8, 27, 1.3, { b: true }),
  T("ord", "171-4420918-7730156", 20, 27, 1.3),
  T("ordDL", "Order Date:", 8, 29.2, 1.3, { b: true }),
  T("ordD", "20.11.2026", 18, 29.2, 1.3),
  T("noL", "Invoice Number :", 62, 27, 1.3, { b: true }),
  BX("no", "AGR-BLR-204418", [76.5, 26.9, 13, 1.6], 1.3),
  T("dateL", "Invoice Date :", 62, 29.2, 1.3, { b: true }),
  BX("date", "21.11.2026", [76.5, 29.1, 9, 1.6], 1.3),
  ...rowOf("th", 34, azX, ["Sl.", "Description", "Unit Price", "Qty", "Net Amount", "Tax", "Total Amount"], 1.2, { b: true }),
  RL(8, 36, 84),
  ...azRows.flatMap((r, i) => rowOf(`r${i}_`, 37.5 + i * 3.2, azX, r, 1.25)).filter((it) => it.kind === "text" && it.t !== ""),
  RL(8, 50.5, 84),
  T("totL", "TOTAL:", 8, 52.4, 1.6, { b: true }),
  BX("total", "₹3,430.26", [80.5, 52.1, 11, 2.1], 1.6, { b: true }),
  T("wordsL", "Amount in Words:", 8, 57, 1.3, { b: true }),
  T("words", "Three Thousand Four Hundred Thirty Rupees and Twenty-Six Paise only", 8, 59.2, 1.3, { b: true }),
  T("for", "For Agrabah Bazaar Retail Pvt Ltd:", 66, 66, 1.3, { b: true }),
  T("sign", "Authorized Signatory", 74, 78, 1.3, { b: true }),
  T("foot", "Page 1 of 2", 8, 93, 1.2, { c: "#777" }),
];
const agrabah2 = [
  T("ptL", "Payment Transaction ID:", 8, 8, 1.3, { b: true }),
  T("pt", "111EXAMPLE4Z9QKPX2", 8, 10.2, 1.3),
  T("dtL", "Date & Time:", 34, 8, 1.3, { b: true }),
  T("dt", "21/11/2026, 10:42:07 hrs", 34, 10.2, 1.3),
  T("ivL", "Invoice Value:", 60, 8, 1.3, { b: true }),
  T("iv", "3,430.26", 60, 10.2, 1.3),
  T("mpL", "Mode of Payment:", 76, 8, 1.3, { b: true }),
  T("mp", "Credit Card", 76, 10.2, 1.3),
  RL(8, 13.4, 84),
  T("note", "Please note that this invoice is not a demand for payment", 8, 16, 1.2, { c: "#777" }),
  T("foot", "Page 2 of 2", 8, 93, 1.2, { c: "#777" }),
];
const PARTS = [
  "Arduino Nano clone", "SG90 micro servo", "L298N motor driver", "HC-SR04 ultrasonic sensor", "DHT22 temperature sensor", "OLED display, 0.96 in",
  "18650 cell holder, 2 slot", "TP4056 charger module", "LM2596 buck converter", "MG90S metal gear servo", "IR obstacle sensor", "Relay module 5 V, 4 channel",
  "Rotary encoder KY-040", "LED ring, 16 pixel", "Limit switch, roller lever", "GT2 timing belt, 2 m", "GT2 pulley, 20 tooth", "608ZZ bearing",
  "M3 heat-set inserts (100)", "JST-XH connector kit", "Dupont crimp kit", "Heat shrink tube set", "Solder wire 60/40, 100 g", "Polyimide tape 20 mm",
  "PLA filament 1 kg, black", "PETG filament 1 kg, clear", "Brass nozzle 0.4 mm (5)", "Stepper cable 1 m (4)", "Aluminium extrusion 2020, 500 mm", "T-nut M5 (50)",
  "Corner bracket 2020 (10)", "Lead screw T8, 300 mm", "Flexible coupler 5 to 8 mm", "Linear bearing LM8UU (4)", "Power supply 12 V 5 A", "DC barrel jack (10)",
  "Toggle switch SPDT (5)", "Fuse holder, inline (5)",
];
const pcRows = PARTS.map((n, i) => {
  const q = ((i * 7) % 9) + 1;
  const r = 4500 + ((i * 3719) % 520) * 100;
  return { n, q, r, a: q * r };
});
const pcSum = pcRows.reduce((a, x) => a + x.a, 0);
const pcTax = Math.round(pcSum * 0.09);
const pcTot = pcSum + 2 * pcTax;
const num = (p: number) => figures({ paise: p, currency: "INR" });
const pcX = [8, 12, 56, 64, 72, 82];
const pcHead = (y: number) => [...rowOf("th", y, pcX, ["#", "Description", "HSN", "Qty", "Rate", "Amount"], 1.3, { b: true }), RL(8, y + 2, 84)];
const pcRow = (x: (typeof pcRows)[number], i: number, y: number) => rowOf(`i${i}_`, y, pcX, [String(i + 1), x.n, "8542", String(x.q), num(x.r), num(x.a)], 1.4);
const peach1 = [
  BX("vendor", "PEACH CREEK ELECTRONICS PVT LTD", [8, 6, 44, 2.6], 2.6, { b: true }),
  T("addr", "Unit 4, Example Industrial Estate, Bengaluru 560000", 8, 9.4, 1.4),
  T("gstinL", "GSTIN:", 8, 11.4, 1.4),
  BX("gstin", "00AAGCP6612F1ZX", [15, 11.3, 13, 1.6], 1.4),
  T("doc", "TAX INVOICE", 70, 6, 2.2, { b: true }),
  T("noL", "Invoice No.", 62, 11, 1.4),
  BX("no", "PCE/26-27/3391", [76, 10.9, 12, 1.6], 1.4, { b: true }),
  T("dateL", "Invoice Date", 62, 13.4, 1.4),
  BX("date", "24-Nov-2026", [76, 13.3, 9.2, 1.6], 1.4),
  T("billto", "Bill to: Makerspace, Monsters University, Bengaluru", 8, 19, 1.4),
  ...pcHead(25),
  ...pcRows.slice(0, 14).flatMap((x, i) => pcRow(x, i, 28.5 + i * 4)),
  T("cont", "Continued on page 2", 8, 88, 1.3, { i: true }),
  T("foot", "Page 1 of 3", 8, 93, 1.2, { c: "#777" }),
];
const peach2 = [
  ...pcHead(6),
  ...pcRows.slice(14, 34).flatMap((x, i) => pcRow(x, i + 14, 9.5 + i * 4)),
  T("cont", "Continued on page 3", 8, 89.5, 1.3, { i: true }),
  T("foot", "Page 2 of 3", 8, 93, 1.2, { c: "#777" }),
];
const peach3 = [
  ...pcHead(6),
  ...pcRows.slice(34).flatMap((x, i) => pcRow(x, i + 34, 9.5 + i * 4)),
  RL(58, 27, 34),
  T("taxL", "Taxable value", 58, 28.5, 1.4),
  T("tax", num(pcSum), 82, 28.5, 1.4),
  T("cgL", "CGST 9%", 58, 31.1, 1.4),
  T("cg", num(pcTax), 82, 31.1, 1.4),
  T("sgL", "SGST 9%", 58, 33.7, 1.4),
  T("sg", num(pcTax), 82, 33.7, 1.4),
  T("totL", "Grand Total", 58, 38.5, 1.9, { b: true }),
  BX("total", formatRupees({ paise: pcTot, currency: "INR" }), [77, 38.2, 15, 2.2], 1.9, { b: true }),
  T("sign", "Authorised signatory", 70, 70, 1.3),
  T("foot", "Page 3 of 3", 8, 93, 1.2, { c: "#777" }),
];

// ---------- fields ----------

type MField = { -readonly [K in keyof ReviewField]: ReviewField[K] };
const rs = (paise: number): Money => ({ paise, currency: "INR" });
const at = (page: number, rect: Rect): Place => ({ page, rect });
function field(required: boolean, f: Partial<MField>): MField {
  return {
    required, state: "located", value: null, box: null, labelWord: null, printedBox: null, hint: null, candidates: null,
    confirmed: false, byBill: false, marked: false, placed: false, differs: false, absent: false, ...f,
  };
}
const cand = (value: Money | string, text: string, sub: string, printedLabel: string, box: Place, labelWord: string): Candidate => ({ value, text, sub, printedLabel, box, labelWord });
type Kind = "invoice" | "informal";
const req = (kind: Kind, k: FieldKey) => k === "total" || k === "date" || k === "vendor" || (k === "billNo" && kind === "invoice");
function fields(kind: Kind, f: Record<FieldKey, Partial<MField>>): Record<FieldKey, MField> {
  return Object.fromEntries(FIELD_KEYS.map((k) => [k, field(req(kind, k), f[k])])) as Record<FieldKey, MField>;
}
const loc = (value: Money | string, box: Place, labelWord: string | null = null): Partial<MField> => ({ state: "located", value, box, labelWord });

type Seed = Omit<ReviewBill, "version" | "fields" | "confirmed" | "reopened" | "pages" | "sourceUrl" | "reason"> & { pages: Page[]; fields: Record<FieldKey, MField> };
const src = (n: number) => `https://paperless.example.edu/documents/${n}`;

function seeds(): Seed[] {
  const DB = at(1, [70, 24.8, 12, 2.4]);
  const dexterFields = (p: 1 | 2) =>
    fields("invoice", {
      total: loc(rs(p === 1 ? 649000 : 318600), at(p, [80.5, 49.7, 11.5, 2.2]), `${p === 2 ? "p2_" : ""}totL`),
      date: loc(p === 1 ? "2026-11-17" : "2026-11-19", at(p, [78, 15.3, 12.4, 1.6]), `${p === 2 ? "p2_" : ""}dateL`),
      billNo:
        p === 1
          ? loc("DRS-2611-0412", at(1, [78, 12.9, 11.2, 1.6]), "noL")
          : {
              state: "check",
              value: "8830015527",
              hint: "The reader chose the Reference Number. The page also has an Invoice #.",
              candidates: [
                cand("DRS-2611-0419", "DRS-2611-0419", "printed as “Invoice #”", "Invoice #", at(2, [78, 12.9, 11.2, 1.6]), "p2_noL"),
                cand("8830015527", "8830015527", "printed as “Reference Number” · the reader’s pick", "Reference Number", at(2, [78, 10.5, 8.6, 1.6]), "p2_refL"),
              ],
            },
      vendor: loc("Dexter Robotics Supply LLP", at(p, [8, 5.9, 44, 2.5])),
      gstin: loc("00AAGFD7350Q1ZB", at(p, [15, 11.1, 13, 1.6]), `${p === 2 ? "p2_" : ""}gstinL`),
    });
  const list: Seed[] = [
    {
      ref: "B-431", expenseRef: "E-213", invoiceOf: null, reading: "ready",
      payment: { amount: rs(1864342), date: "2026-11-14", method: "UPI · Savings account" },
      pages: [pageOf(1, duckburg, A4, "#fff", true, "")],
      fields: fields("invoice", {
        total: loc(rs(1864342), at(1, [79.5, 55.7, 12.5, 2.2]), "totL"),
        date: loc("2026-11-14", at(1, [76, 13.3, 9.2, 1.6]), "dateL"),
        billNo: loc("DC/26-27/01847", at(1, [76, 10.9, 12, 1.6]), "noL"),
        vendor: loc("Duckburg Components Pvt Ltd", at(1, [8, 6, 42, 2.6])),
        gstin: loc("00AAKCD4821M1ZR", at(1, [15, 11.3, 13, 1.6]), "gstinL"),
      }),
    },
    {
      ref: "B-432", expenseRef: "E-214", invoiceOf: null, reading: "ready",
      payment: { amount: rs(236000), date: "2026-11-06", method: "UPI · Savings account" },
      pages: [pageOf(1, townsville, 3 / 4, "#3B3833", true, "")],
      fields: fields("invoice", {
        total: loc(rs(236000), at(1, [69.5, 61.6, 13.5, 3.2]), "totL"),
        date: {
          state: "check", value: "2026-11-06", hint: "Printed 06/11/2026 · could be 6 Nov or 11 Jun",
          candidates: [cand("2026-11-06", "6 Nov 2026", "day of the Payment", "Date", DB, "dateL"), cand("2026-06-11", "11 Jun 2026", "month first", "Date", DB, "dateL")],
        },
        billNo: loc("1482", at(1, [26, 24.7, 6.5, 2.8]), "noL"),
        vendor: loc("Townsville Hardware & Tools", at(1, [18, 9.8, 54, 3.8])),
        gstin: { state: "missing" },
      }),
    },
    {
      ref: "B-433", expenseRef: "E-215", invoiceOf: null, reading: "ready",
      payment: { amount: rs(118000), date: "2026-11-13", method: "Cash" },
      pages: [pageOf(1, endsville, 148 / 210, "#FAF7EE", false, "")],
      fields: fields("informal", {
        total: { state: "unlocated", value: rs(115000) },
        date: { state: "unlocated", value: "2026-11-13" },
        billNo: { state: "missing" },
        vendor: loc("Endsville Stationers & Xerox", at(1, [12, 6.8, 59, 3.4])),
        gstin: { state: "missing" },
      }),
    },
    {
      ref: "B-434", expenseRef: "E-216", invoiceOf: { index: 1, count: 2, pages: [1, 1] }, reading: "ready",
      payment: { amount: rs(967600), date: "2026-11-17", method: "Credit card" },
      pages: [pageOf(1, dexter(1), A4, "#fff", true, "")],
      fields: dexterFields(1),
    },
    {
      ref: "B-435", expenseRef: "E-216", invoiceOf: { index: 2, count: 2, pages: [2, 2] }, reading: "ready",
      payment: { amount: rs(967600), date: "2026-11-17", method: "Credit card" },
      pages: [pageOf(2, dexter(2), A4, "#fff", true, "p2_")],
      fields: dexterFields(2),
    },
    {
      ref: "B-436", expenseRef: "E-217", invoiceOf: null, reading: "ready",
      payment: { amount: rs(343026), date: "2026-11-21", method: "Credit card" },
      pages: [pageOf(1, agrabah1, A4, "#fff", true, ""), pageOf(2, agrabah2, A4, "#fff", true, "p2_")],
      fields: fields("invoice", {
        total: loc(rs(343026), at(1, [80.5, 52.1, 11, 2.1]), "totL"),
        date: loc("2026-11-21", at(1, [76.5, 29.1, 9, 1.6]), "dateL"),
        billNo: loc("AGR-BLR-204418", at(1, [76.5, 26.9, 13, 1.6]), "noL"),
        vendor: loc("Agrabah Bazaar Retail Pvt Ltd", at(1, [8, 14.1, 36, 1.9])),
        gstin: loc("00AAHCA4321K1Z6", at(1, [26.5, 21.4, 13.5, 1.6]), "gstinL"),
      }),
    },
    {
      ref: "B-437", expenseRef: "E-218", invoiceOf: null, reading: "ready",
      payment: { amount: rs(pcTot), date: "2026-11-24", method: "UPI · Savings account" },
      pages: [pageOf(1, peach1, A4, "#fff", true, ""), pageOf(2, peach2, A4, "#fff", true, "p2_"), pageOf(3, peach3, A4, "#fff", true, "p3_")],
      fields: fields("invoice", {
        total: loc(rs(pcTot), at(3, [77, 38.2, 15, 2.2]), "p3_totL"),
        date: loc("2026-11-24", at(1, [76, 13.3, 9.2, 1.6]), "dateL"),
        billNo: loc("PCE/26-27/3391", at(1, [76, 10.9, 12, 1.6]), "noL"),
        vendor: loc("Peach Creek Electronics Pvt Ltd", at(1, [8, 6, 44, 2.6])),
        gstin: loc("00AAGCP6612F1ZX", at(1, [15, 11.3, 13, 1.6]), "gstinL"),
      }),
    },
  ];
  // ponytail: the long batch's last five are B-431 again under their own refs; enough for the phone's scrolling marks
  // S4's batch (?batch=paid): B-436 with the bill ₹50.00 more, then paid ₹50.00 more; B-431 paid ₹50.00 more, over the limit too
  const paid = (from: Seed, ref: string, expenseRef: string, by: number): Seed => ({ ...copy(from), ref, expenseRef, payment: { ...from.payment, amount: rs(from.payment.amount.paise + by) } });
  return [
    ...list,
    ...MANY.map((ref, i) => ({ ...copy(list[0]), ref, expenseRef: `E-${219 + i}` })),
    paid(list[5], "B-443", "E-224", -5000),
    paid(list[5], "B-444", "E-225", 5000),
    paid(list[0], "B-445", "E-226", 5000),
  ];
}
const MANY = ["B-438", "B-439", "B-440", "B-441", "B-442"] as const;
let SEEDS: Seed[] | undefined; // built on first use: bill-review.ts and this module import each other
const sourceOf: Record<string, number> = { "B-431": 431, "B-432": 432, "B-433": 433, "B-434": 434, "B-435": 434, "B-436": 436, "B-437": 437, ...Object.fromEntries(MANY.map((r) => [r, 431])), "B-443": 436, "B-444": 436, "B-445": 431 };
const BATCHES = {
  default: ["B-431", "B-432", "B-433", "B-434", "B-435"],
  pages: ["B-431", "B-436", "B-437"],
  many: ["B-431", "B-432", "B-433", "B-434", "B-435", "B-436", "B-437", ...MANY],
  paid: ["B-431", "B-443", "B-444", "B-445", "B-433"],
} as const;

// ---------- the store: one copy per Claimant ----------

type MBill = { -readonly [K in Exclude<keyof ReviewBill, "fields">]: ReviewBill[K] } & { fields: Record<FieldKey, MField> };
type Rec = { bill: MBill; pre: Record<FieldKey, MField> | null };
type Step = { step: HistoryStep; pre: Map<string, Record<FieldKey, MField> | null> };
export type Sim = "reading" | "failed" | "noPreview" | "noPage2";
type Claim = { batch: keyof typeof BATCHES; recs: Rec[]; visits: Map<string, Step[]>; sim: { ref: string; kind: Sim } | null; locked: Set<string> };

const copy = <T>(v: T): T => structuredClone(v);
function fresh(batch: keyof typeof BATCHES): Claim {
  const recs = BATCHES[batch].map((ref) => {
    const s = (SEEDS ??= seeds()).find((x) => x.ref === ref)!;
    return { bill: { ...copy(s), version: 1, confirmed: false, reopened: false, reason: null, sourceUrl: src(sourceOf[ref]) } as MBill, pre: null };
  });
  return { batch, recs, visits: new Map(), sim: null, locked: new Set() };
}
const claims = new Map<string, Claim>();
const claimOf = (actor: Actor) => {
  let c = claims.get(actor.claimantId);
  if (!c) claims.set(actor.claimantId, (c = fresh("default")));
  return c;
};

/** A Bill as the screen sees it: the address's simulated state laid over the record (comp 690-691, 1342-1343). */
function view(c: Claim, r: Rec): ReviewBill {
  const b = r.bill;
  const sim = c.sim?.ref === b.ref ? c.sim.kind : null;
  if (!sim) return copy(b);
  const v = copy(b);
  if (sim === "reading") v.reading = "reading";
  if (sim === "failed") {
    v.reading = "failed";
    for (const k of FIELD_KEYS)
      if (!v.fields[k].confirmed) v.fields[k] = { ...v.fields[k], state: "missing", value: null, box: null, labelWord: null, candidates: null, hint: null };
  }
  if (sim === "noPreview") v.pages = null;
  if (sim === "noPage2" && v.pages && v.pages.length > 1) v.pages = v.pages.map((p, i) => (i === 1 ? { ...p, src: null } : p));
  return v;
}
const views = (c: Claim) => c.recs.map((r) => view(c, r));
const snap = (b: MBill): BillSnap => copy({ ref: b.ref, fields: b.fields, confirmed: b.confirmed, reopened: b.reopened, reason: b.reason });
const sameSnap = (a: BillSnap, b: BillSnap) => JSON.stringify(a) === JSON.stringify(b);

/** Fixture only: what the address asks for (?batch=pages, ?sim=…, ?reset=1), set before `load`. */
export function fixtureAddress(actor: Actor, q: { batch?: string; sim?: string; reset?: boolean; bill?: string }) {
  const batch = q.batch === "pages" || q.batch === "many" || q.batch === "paid" ? q.batch : "default";
  let c = claimOf(actor);
  if (q.reset || c.batch !== batch) claims.set(actor.claimantId, (c = fresh(batch)));
  const kind = (["reading", "failed", "noPreview", "noPage2"] as const).find((s) => s === q.sim);
  const ref = c.recs.find((r) => r.bill.ref === q.bill)?.bill.ref ?? c.recs[0].bill.ref;
  c.sim = kind ? { ref, kind } : null;
}
/** Fixture only (tests): put a Bill on a submitted Claim (ADR 0009). */
export const fixtureLock = (actor: Actor, ref: string) => claimOf(actor).locked.add(ref);

// ---------- the commands, rule for rule ----------

function findOnPage(b: MBill, k: FieldKey, v: Money | string): Place | null {
  for (const p of b.pages ?? [])
    for (const w of p.words ?? []) {
      const ok =
        k === "total"
          ? /[.₹]|\/-|Rs/.test(w.text) && isMoney(v) && paise(parseAmount(w.text)) === v.paise
          : k === "date"
            ? dateForms(v as string).includes(w.text.trim().toLowerCase())
            : w.text.trim().toLowerCase() === String(v).toLowerCase();
      if (ok) return { page: p.number, rect: w.rect };
    }
  return null;
}

function validValue(k: FieldKey, v: Money | string, fromPage: boolean): boolean {
  if (k === "total") return isMoney(v) && Number.isSafeInteger(v.paise) && v.paise >= 0;
  if (typeof v !== "string") return false;
  if (k === "date") return validIso(v) !== null;
  if (k === "gstin" && fromPage) return asGstin(v) === v;
  return v.trim() !== "";
}
const validPlace = (b: MBill, p: Place) =>
  !!b.pages?.some((pg) => pg.number === p.page) && p.rect.length === 4 && p.rect.every((n) => Number.isFinite(n)) && p.rect[2] >= 0 && p.rect[3] >= 0;

/** Changing a value on a confirmed Bill takes it back to review (ADR 0009 rule 1); that field counts as confirmed again (R5-1). */
function reopen(b: MBill, k: FieldKey) {
  b.fields[k].byBill = false;
  if (!b.confirmed) return;
  b.confirmed = false;
  b.reopened = true;
}

type Outcome = { entry: UndoEntry["kind"]; field: FieldKey | null } | Refusal;

function apply(c: Claim, r: Rec, cmd: Exclude<ReviewCommand, { type: "undo-last" }>): Outcome {
  const b = r.bill;
  const v = view(c, r);
  const k = "field" in cmd ? cmd.field : null;
  const f = k ? b.fields[k] : null;
  const shownF = k ? v.fields[k] : null;
  const bad = (field: FieldKey, what: "value" | "action" = "action"): Refusal => ({ why: "invalid", field, what });
  switch (cmd.type) {
    case "set": {
      if (!f || !validValue(cmd.field, cmd.value, cmd.from === "page")) return bad(cmd.field, "value");
      if (v.reading === "reading" && cmd.field !== "total") return { why: "reading" };
      if (cmd.from === "page") {
        // finishLocate 835-837; and "Use the page value" (confirmField 767): same rules
        if (!validPlace(b, cmd.at)) return bad(cmd.field);
        Object.assign(f, { value: cmd.value, box: cmd.at, labelWord: null, marked: false, placed: true, state: "located", confirmed: true, candidates: null });
        reopen(b, cmd.field);
        return { entry: "from-page", field: cmd.field };
      }
      // commitEdit 812-821
      f.value = cmd.value;
      f.candidates = null;
      const found = findOnPage(b, cmd.field, cmd.value);
      if (found) Object.assign(f, { box: found, state: "located", marked: false, placed: false, differs: false, printedBox: null });
      else {
        const noText = !!b.pages?.every((p) => p.words === null);
        f.differs = !(noText || f.marked);
        if (!f.marked) {
          if (f.box && f.state === "located") f.printedBox = f.box;
          f.box = null;
        }
        if (f.state === "missing" || f.state === "located" || f.state === "check") f.state = "unlocated";
      }
      f.absent = false;
      f.confirmed = true;
      reopen(b, cmd.field);
      return { entry: "edit", field: cmd.field };
    }
    case "pick": {
      const cd = f?.candidates?.[cmd.choice - 1];
      if (!f || !cd || (f.confirmed && !f.byBill)) return bad(cmd.field);
      Object.assign(f, { value: cd.value, box: cd.box, labelWord: cd.labelWord, state: "located", candidates: null, confirmed: true });
      reopen(b, cmd.field);
      return { entry: "field-confirm", field: cmd.field };
    }
    case "mark": {
      if (!f || !validPlace(b, cmd.at)) return bad(cmd.field);
      f.marked = true;
      f.box = cmd.at;
      reopen(b, cmd.field);
      return { entry: "mark", field: cmd.field };
    }
    case "absent": {
      if (!f || shownF!.state !== "missing" || f.required) return bad(cmd.field);
      Object.assign(f, { confirmed: true, absent: true, state: "missing", value: null });
      return { entry: "absent", field: cmd.field };
    }
    case "confirm-field": {
      if (!f || (shownF!.candidates && !f.confirmed) || (shownF!.value === null && !f.absent)) return bad(cmd.field);
      f.confirmed = true;
      return { entry: "field-confirm", field: cmd.field };
    }
    case "confirm-bill": {
      const why = blockedReason(v);
      if (why) return { why };
      const ctx = { bills: views(c) };
      const st = stops(v, ctx);
      // S4: the seam's own guard; the screen never relies on its check alone
      if (st.length) return st.length === 1 && reasonOnly(v, ctx) ? { why: "reason" } : { why: "stops", count: st.length };
      r.pre = copy(b.fields);
      for (const key of FIELD_KEYS) {
        const x = b.fields[key];
        if (!x.confirmed) {
          x.confirmed = true;
          x.byBill = true;
          if (x.state === "missing" || x.value === null) x.absent = true;
        }
      }
      b.confirmed = true;
      b.reopened = false;
      return { entry: "bill-confirm", field: null };
    }
    case "reason": {
      // S4: asked only of a Bill paid more than its total. A new reason on a confirmed Bill reopens it, as any edit does.
      if (!paidMore(v, views(c))) return bad("total");
      b.reason = cmd.reason;
      if (b.confirmed) Object.assign(b, { confirmed: false, reopened: true });
      return { entry: "reason", field: null };
    }
    case "keep-value": // its own path in act: no undo step
    case "use-newer": // the fictional bills have no newer file
    case "keep-first":
      return bad("total");
    case "undo-confirm": {
      if (!b.confirmed) return { why: "nothing-to-undo" };
      if (r.pre) b.fields = r.pre;
      r.pre = null;
      b.confirmed = false;
      b.reopened = false;
      return { entry: "reopen", field: null };
    }
  }
}

function undoLast(c: Claim, visit: string, n: number): ActResult {
  const stack = c.visits.get(visit) ?? [];
  if (!Number.isInteger(n) || n < 1 || n > stack.length) return { ok: false, refusal: { why: "nothing-to-undo" }, bills: [] };
  const chosen = stack.slice(-n).reverse(); // newest first
  const touched = [...new Set(chosen.flatMap((s) => s.step.bills.map((x) => x.before.ref)))];
  const recs = touched.map((ref) => c.recs.find((r) => r.bill.ref === ref));
  const refuse = (refusal: Refusal): ActResult => ({ ok: false, refusal, bills: recs.filter((r): r is Rec => !!r).map((r) => view(c, r)) });
  if (recs.some((r) => !r)) return refuse({ why: "gone" });
  if (touched.some((ref) => c.locked.has(ref))) return refuse({ why: "locked" });
  // All or none: each step must find its Bills exactly as it left them.
  const now = new Map(recs.map((r) => [r!.bill.ref, snap(r!.bill)]));
  for (const s of chosen)
    for (const x of s.step.bills) {
      if (!sameSnap(now.get(x.before.ref)!, x.after)) return refuse({ why: "stale" });
      now.set(x.before.ref, x.before);
    }
  for (const s of chosen)
    for (const x of s.step.bills) {
      const r = c.recs.find((q) => q.bill.ref === x.before.ref)!;
      Object.assign(r.bill, copy({ fields: x.before.fields, confirmed: x.before.confirmed, reopened: x.before.reopened, reason: x.before.reason }));
      r.pre = copy(s.pre.get(x.before.ref) ?? null);
    }
  for (const r of recs) r!.bill.version++;
  stack.splice(stack.length - n, n);
  return { ok: true, bills: recs.map((r) => view(c, r!)), undone: chosen.map((s) => s.step.entry) };
}

const MAX_VISITS = 8;

export const fixtureReview: BillReview = {
  address: fixtureAddress,
  async load(actor, visit) {
    const c = claimOf(actor);
    let id = visit && c.visits.has(visit) ? visit : null;
    if (!id) {
      id = randomUUID();
      c.visits.set(id, []);
      while (c.visits.size > MAX_VISITS) c.visits.delete(c.visits.keys().next().value!);
    }
    return { visit: id, bills: views(c) };
  },
  async act(actor, input) {
    const cmd = parseCommand(input); // cheap, and the store never trusts its caller to have checked
    if (!cmd) return malformed;
    const c = claimOf(actor);
    if (cmd.type === "undo-last") return undoLast(c, cmd.visit, cmd.steps);
    const r = c.recs.find((x) => x.bill.ref === cmd.ref);
    if (!r) return { ok: false, refusal: { why: "gone" }, bills: [] };
    const refuse = (refusal: Refusal): ActResult => ({ ok: false, refusal, bills: [view(c, r)] });
    if (c.locked.has(r.bill.ref)) return refuse({ why: "locked" });
    if (cmd.version !== r.bill.version) return refuse({ why: "stale" });
    if (cmd.type === "keep-value") {
      // the typed values that are not on the page are the ones kept: the marks go, and nothing to undo (as Books)
      const off = FIELD_KEYS.filter((k) => r.bill.fields[k].differs);
      if (!off.length) return refuse({ why: "invalid", field: "total", what: "action" });
      for (const k of off) r.bill.fields[k].differs = false;
      r.bill.version++;
      return { ok: true, bills: [view(c, r)] };
    }
    const before = snap(r.bill);
    const preBefore = copy(r.pre);
    const out = apply(c, r, cmd);
    if ("why" in out) {
      // a refused command changes nothing
      Object.assign(r.bill, copy({ fields: before.fields, confirmed: before.confirmed, reopened: before.reopened, reason: before.reason }));
      r.pre = preBefore;
      return refuse(out);
    }
    r.bill.version++;
    const step: HistoryStep = { entry: { kind: out.entry, field: out.field, ref: r.bill.ref }, bills: [{ before, after: snap(r.bill) }] };
    c.visits.get(cmd.visit)?.push({ step, pre: new Map([[r.bill.ref, preBefore]]) });
    return { ok: true, bills: [view(c, r)], step };
  },
};
