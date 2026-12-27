// Runs Bill review's behaviour walks against a running app (spec "Tests to add" 7, 8, 12, 13), in headless Chrome over
// the DevTools protocol: no browser library. The app must run with the demo sign-in (DUES_DEMO_LOGIN=1); the walks sign
// in as the demo Claimant through the login's own form endpoint, as a person would. Nothing here bypasses sign-in.
//
//   bun scripts/review-walk.ts http://127.0.0.1:3000 [--shots <dir>]
//
// Exits 1 if any check fails. With --shots, writes the captures the spec compares with the comps.
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as walk from "./review-walk.page.js";

const base = process.argv[2]?.replace(/\/$/, "");
if (!base?.startsWith("http")) throw new Error("usage: bun scripts/review-walk.ts <app origin> [--shots <dir>]");
const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ---------- the browser ----------
const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(tmpdir(), `review-walk-${port}`);
const chrome = Bun.spawn([CHROME, "--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--hide-scrollbars", "about:blank"], { stderr: "ignore" });
let url = "";
for (let i = 0; i < 100 && !url; i++) {
  try {
    url = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t: { type: string }) => t.type === "page").webSocketDebuggerUrl;
  } catch {
    await Bun.sleep(100);
  }
}
const sock = new WebSocket(url);
await new Promise((r) => (sock.onopen = r));
let seq = 0;
const waiting = new Map<number, (v: { result?: any; error?: any }) => void>();
const errors: string[] = [];
sock.onmessage = (m) => {
  const d = JSON.parse(String(m.data));
  if (d.id) waiting.get(d.id)?.(d);
  if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails?.exception?.description ?? d.params.exceptionDetails?.text);
  if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map((a: { value?: string; description?: string }) => a.value ?? a.description).join(" "));
};
const send = (method: string, params: object = {}) =>
  new Promise<any>((r, j) => {
    waiting.set(++seq, (d) => (d.error ? j(new Error(`${method}: ${d.error.message}`)) : r(d.result)));
    sock.send(JSON.stringify({ id: seq, method, params }));
  });
const evaluate = async <T>(expression: string): Promise<T> => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value as T;
};
/** One of the walk's functions, called in the page with JSON arguments. */
const run = <T>(fn: (...a: any[]) => unknown, ...args: unknown[]) => evaluate<T>(`(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(",")})`);
await send("Page.enable");
await send("Runtime.enable");

type Look = { w: number; h: number; theme: "dark" | "light"; motion?: "reduce"; mobile?: boolean };
async function look({ w, h, theme, motion, mobile }: Look) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: mobile ?? w < 720 });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: motion ?? "no-preference" }] });
}
async function open(path: string, l: Look) {
  await look(l);
  await send("Page.navigate", { url: base + path });
  for (let i = 0; i < 200; i++) {
    await Bun.sleep(100);
    if (await evaluate<boolean>(`document.readyState === "complete" && !!document.querySelector("#vroot .btn.pri, #end")`).catch(() => false)) return;
  }
  throw new Error(`${path} did not load`);
}
const fresh = (l: Look, q = "bill=B-431") => open(`/bills/review?reset=1&${q}`, l);
async function shot(name: string) {
  if (!shots) return;
  await Bun.sleep(1200); // the light and the camera settle
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
/** A real key press, through the browser's input pipeline: Tab moves focus and Enter follows a link, as a person's would. */
async function press(k: "Tab" | "Enter" | "Escape", shift = false) {
  const code = { Tab: 9, Enter: 13, Escape: 27 }[k];
  const modifiers = shift ? 8 : 0;
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, modifiers, ...(k === "Enter" ? { text: "\r" } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code, modifiers });
}
/** A real tap or click at a point, through the browser's input pipeline. */
async function click(x: number, y: number) {
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
}
const key = (k: string, o: object = {}) => evaluate(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true, ...${JSON.stringify(o)} }))`);

// ---------- sign in as the demo Claimant ----------
await open("/login", { w: 1440, h: 900, theme: "dark" }).catch(() => {});
const signedIn = await evaluate<number>(`(async () => { const f = new FormData(); f.set("who", "dexter"); return (await fetch("/auth/demo", { method: "POST", body: f })).status; })()`);
if (signedIn !== 200) throw new Error(`demo sign-in answered ${signedIn}: is DUES_DEMO_LOGIN=1 set?`);

// ---------- the checks ----------
type Row = { id: string; name: string; pass: boolean; got: string };
const report: { title: string; rows: Row[] }[] = [];
const LAPTOP: Look = { w: 1440, h: 900, theme: "dark" };
const PHONE: Look = { w: 390, h: 844, theme: "dark" };

// 7: the comp's two walks
{
  await fresh(LAPTOP);
  const rows = await run<Row[]>(walk.laptop);
  for (const sim of ["reading", "failed", "noPreview"]) {
    await fresh(LAPTOP, `bill=B-431&sim=${sim}`);
    rows.push(await run<Row>(walk.laptopState, sim));
  }
  report.push({ title: "7 · laptop walk (1440 × 900)", rows });
  await fresh(PHONE);
  report.push({ title: "7 · phone walk (390 × 844)", rows: await run<Row[]>(walk.phone) });
}

// R3-4 on the phone: a focused field sits fully above the pinned footer, on arrival by J and at every Tab after it
{
  const rows: Row[] = [];
  const inView = `(() => { const a = document.activeElement, f = a?.closest(".ft:not(.btn)"); if (!f) return ""; const r = f.getBoundingClientRect(), s = document.querySelector(".B-scroll").getBoundingClientRect(), p = document.querySelector(".B-pin").getBoundingClientRect();
    return (r.top >= s.top - 1 && r.bottom <= p.top + 1 ? "in " : "OUT ") + f.dataset.key + " " + Math.round(r.top) + "-" + Math.round(r.bottom) + " pin " + Math.round(p.top); })()`;
  await fresh(PHONE, "bill=B-434");
  await key("j");
  await Bun.sleep(1200); // the column's rise and the smooth scroll settle
  const seen = [await evaluate<string>(inView)];
  for (let i = 0; i < 4; i++) {
    await press("Tab");
    await Bun.sleep(700);
    seen.push(await evaluate<string>(inView));
  }
  const fields = seen.filter(Boolean);
  rows.push({ id: "PH15", name: "R3-4: J onto B-435 and four Tabs on: each focused field fully above the pinned footer", pass: fields.length >= 3 && fields.every((x) => x.startsWith("in ")), got: fields.join("; ") });
  report.push({ title: "R3-4 on the phone (390 × 844)", rows });
}

// the bar (round 2): the wordmark is the way Home on the laptop; on the phone the bar fits, both themes, 5 and 12 Bills
{
  const rows: Row[] = [];
  await fresh(LAPTOP);
  const before = await run<string>(walk.barRects);
  // a click on the bar's empty left edge sets where Tab starts, as it does for a person; then a real Tab
  for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: 4, y: 24, button: "left", clickCount: 1 });
  await press("Tab");
  const first = await evaluate<{ cls: string; name: string; href: string; ring: string; inBar: boolean }>(`(() => { const a = document.activeElement, s = getComputedStyle(a); return { cls: a.className, name: a.getAttribute("aria-label"), href: a.getAttribute("href"), ring: s.outlineStyle + " " + s.outlineWidth + " " + s.outlineOffset, inBar: !!a.closest(".bar") }; })()`);
  const after = await run<string>(walk.barRects);
  rows.push({ id: "HOME1", name: "the first Tab stop in the laptop bar is the wordmark, Home, with its ring", pass: first.inBar && first.cls === "brand" && first.name === "Dues, Home" && first.href === "/" && first.ring === "solid 2px 3px", got: JSON.stringify(first) });
  rows.push({ id: "HOME2", name: "focusing it moves nothing in the bar", pass: before === after, got: before === after ? "same" : `${before} -> ${after}` });
  await press("Enter");
  let path = "";
  for (let i = 0; i < 50 && path !== "/"; i++) {
    await Bun.sleep(100);
    path = await evaluate<string>("location.pathname").catch(() => "");
  }
  rows.push({ id: "HOME3", name: "Enter on it lands on /", pass: path === "/", got: path });
  for (const theme of ["dark", "light"] as const) {
    await fresh({ ...PHONE, theme });
    rows.push(...(await run<Row[]>(walk.phoneBar)).map((r) => ({ ...r, id: `${r.id} ${theme}` })));
    if (theme === "dark") console.log(`info: E-213 on the phone outside the bar: ${JSON.stringify(await run<string[]>(walk.expenseElsewhere, "E-213"))}`);
    await fresh({ ...PHONE, theme }, "batch=many&bill=B-431");
    rows.push(...(await run<Row[]>(walk.phoneBar)).map((r) => ({ ...r, id: `${r.id} ${theme}` })));
  }
  report.push({ title: "the bar (round 2)", rows });
}

// round 3: the fix round's checks, each failing without its fix
{
  const rows: Row[] = [];
  const ok = (id: string, name: string, pass: boolean, got: unknown) => rows.push({ id, name, pass, got: typeof got === "string" ? got : JSON.stringify(got) });
  // 1: on a first load at 390 the tube is laid in the phone's strip: every segment inside it, tick and wash in place.
  // A desktop window 390 wide: hydration draws the laptop's layout first, then the phone's (the production build shows it)
  for (const theme of ["dark", "light"] as const) {
    await fresh({ ...PHONE, theme, mobile: false }, "bill=B-432");
    await Bun.sleep(600);
    const t = await evaluate<{ tube: number[]; segs: number[][]; tick: number; cur: number[]; wash: number[] }>(`(() => {
      const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.right)]; };
      const cur = document.querySelector('.runw .ts[data-k="B-432"]');
      return { tube: r(document.querySelector(".runw .tube")), segs: [...document.querySelectorAll(".runw .ts")].map(r), tick: Math.round(document.querySelector(".runw .ct").getBoundingClientRect().left), cur: r(cur), wash: r(document.querySelector(".room .wash")) };
    })()`);
    const inStrip = t.segs.every(([l, rr]) => l >= t.tube[0] && rr <= t.tube[1]) && t.segs.every(([l], i) => i === 0 || l > t.segs[i - 1][0]);
    const mid = (t.wash[0] + t.wash[1]) / 2;
    ok(`R3-1 ${theme}`, "390 first load: every segment within the strip; the tick under B-432; the wash centred on the lit run", inStrip && t.tick >= t.cur[0] && t.tick <= t.cur[1] && mid >= t.tube[0] && mid <= t.tube[1], t);
  }
  // 3: arriving at a Bill with no text layer on the phone, its page is in view above the name, with the chip's words
  await fresh(PHONE);
  await run(walk.confirmAll, 3);
  await Bun.sleep(900);
  {
    const p = await evaluate<{ ref: string; page: number[]; scroll: number[]; vendor: number; chip: string }>(`(() => {
      const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [Math.round(b.top), Math.round(b.bottom)]; };
      return { ref: document.querySelector(".bar .ids").textContent, page: r(".B-page"), scroll: r(".B-scroll"), vendor: r(".B-ven")[0], chip: document.querySelector(".B-page .vw-chip")?.textContent ?? "" };
    })()`);
    ok("R3-3", "390, confirmed into B-433 (no text layer): the page card at the top of the column, above the name, \"Dues can’t read text here.\"", p.ref.startsWith("B-433") && p.page[0] >= p.scroll[0] && p.page[0] <= p.scroll[0] + 24 && p.page[1] < p.vendor && p.chip === "Dues can’t read text here.", p);
  }
  // 5: the peek at the next Bill is a picture: a tap changes nothing, nothing in it takes focus
  await fresh(PHONE);
  {
    const at = await evaluate<{ x: number; y: number; focusable: number }>(`(() => { const e = document.querySelector(".B-peek"); e.scrollIntoView({ block: "center", behavior: "instant" }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2, focusable: [e, ...e.querySelectorAll("*")].filter((x) => x.tabIndex >= 0).length }; })()`);
    await Bun.sleep(300);
    const before = await evaluate<string>("document.title + location.search");
    await click(at.x, at.y);
    await Bun.sleep(700);
    const after = await evaluate<string>("document.title + location.search");
    ok("R3-5", "390: tapping the peek changes nothing; nothing in it is focusable", before === after && at.focusable === 0, { before, after, focusable: at.focusable });
  }
  // 2: still reading: the arrival and the fields' names say so
  await fresh(LAPTOP, "bill=B-431&sim=reading");
  await Bun.sleep(900);
  {
    const r = await evaluate<{ live: string; names: string[] }>(`({ live: document.querySelector("#live").textContent.trim(), names: [...document.querySelectorAll("#vroot .ft[role=group]")].map((e) => e.getAttribute("aria-label")) })`);
    ok("R3-2", "1440 ?sim=reading: \"Bill B-431, reading the bill\"; every field named as being read, mid-sentence in lower case", r.live === "Bill B-431, reading the bill" && r.names.length === 5 && r.names.every((n) => n.endsWith(", reading the bill")), r);
  }
  // 6: Shift+Tab from the Bill number row lands on candidate 2 inside the Date row
  await fresh(LAPTOP, "bill=B-432");
  await Bun.sleep(600);
  await evaluate(`document.querySelector('#vroot .ft[data-key="billNo"]').focus()`);
  await press("Tab", true);
  await Bun.sleep(300);
  {
    const a = await evaluate<string>(`(() => { const a = document.activeElement; return (a.closest(".ft")?.dataset.key ?? "") + " " + a.className + " " + (a.dataset.n ?? ""); })()`);
    ok("R3-6", "1440 B-432: Shift+Tab from Bill number lands on candidate 2 in the Date row, not on the row", a === "date cand 2", a);
  }
  // 10a: one ring: Edit total focused by keyboard inside the ringed Total
  await fresh(LAPTOP, "batch=pages&bill=B-437");
  await Bun.sleep(600);
  await press("Tab");
  await evaluate(`document.querySelector(".A-hero button.hero").focus()`);
  await Bun.sleep(300);
  {
    const on = await evaluate<string>(`document.activeElement.className`);
    const rings = await evaluate<string[]>(`[...document.querySelectorAll("#vroot *")].filter((e) => { const s = getComputedStyle(e); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2 && !s.outlineColor.endsWith(", 0)") && s.outlineColor !== "transparent" && e.getBoundingClientRect().width > 0; }).map((e) => e.className)`);
    ok("R3-10a", "1440: Edit total, focused inside the Total, keeps focus and shows the one ring", on === "hero" && rings.length === 1 && rings[0] === "hero", { on, rings });
  }
  // 8 and 10b: the Ledger hides the toast; closing it gives focus back to what opened it
  for (const l of [LAPTOP, PHONE]) {
    await fresh(l);
    await run(walk.confirmAll, 4);
    await Bun.sleep(300);
    const opener = await evaluate<string>(`(() => { const a = document.querySelector('#vroot [data-act="undo"]'); a.focus(); return a.textContent; })()`);
    await press("Enter");
    await Bun.sleep(500);
    const open = await evaluate<{ hist: boolean; toast: string }>(`(() => { const t = document.querySelector("#toast"); return { hist: !!document.querySelector("#hist[open]"), toast: !t ? "none" : getComputedStyle(t).display }; })()`);
    ok(`R3-8 ${l.w}`, "the toast is hidden while the Ledger is open", open.hist && (open.toast === "none"), open);
    await press("Escape");
    await Bun.sleep(400);
    const back = await evaluate<{ hist: boolean; act: string; toast: string }>(`(() => { const t = document.querySelector("#toast"); return { hist: !!document.querySelector("#hist[open]"), act: document.activeElement?.dataset.act ?? document.activeElement?.className, toast: !t ? "none" : getComputedStyle(t).display }; })()`);
    ok(`R3-10b ${l.w}`, `closing the Ledger returns focus to "${opener}", and the toast is back`, !back.hist && back.act === "undo" && back.toast !== "none", back);
  }
  // 4: the end has a way out: the wordmark, where the bench's bar had it, Home
  for (const theme of ["dark", "light"] as const) {
    await fresh({ ...LAPTOP, theme });
    await run(walk.confirmAll, 1);
    const box = `(() => { const e = document.querySelector(".review .bar .brand"); if (!e) return "none"; const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].join(",") + " " + e.getAttribute("href"); })()`;
    const before = await evaluate<string>(box);
    await run(walk.confirmAll, 0);
    await Bun.sleep(900);
    const after = await evaluate<string>(box);
    const endbar = await evaluate<boolean>(`!!document.querySelector("#end") && !!document.querySelector(".bar.endbar .brand")`);
    ok(`R3-4 ${theme}`, "1440: at the end the wordmark's box is the bench's, and it links to /", endbar && before === after && after.endsWith(" /"), { before, after });
  }
  report.push({ title: "round 3", rows });
}

// 13 (S1): the last confirm keeps the tube and the room, lit throughout; with reduced motion the end is simply there
{
  const rows: Row[] = [];
  await fresh(LAPTOP);
  await run(walk.confirmAll, 1);
  const r = await run<{ end: boolean; same: boolean; low: number; frames: number; segs: number; from: number; to: number; between: number; layouts: number }>(walk.lastConfirm);
  rows.push({ id: "13a", name: "the last confirm reaches the end on the same room, strip and segment nodes", pass: r.end && r.same && r.segs === 5, got: JSON.stringify(r) });
  rows.push({ id: "13d", name: "the tube runs out to the screen's edge over frames, not in one jump (round 3)", pass: r.to > r.from && r.between >= 3, got: `${r.from} -> ${r.to}, ${r.between} frames between` });
  rows.push({ id: "13e", name: "the run-out moves by transform alone: no width is laid out frame by frame", pass: r.layouts === 1, got: `${r.layouts} laid-out widths seen` });
  rows.push({ id: "13b", name: "no segment below opacity 1 at any frame of the arrival", pass: r.low === 1 && r.frames > 10, got: `lowest ${r.low} over ${r.frames} frames` });
  await fresh({ ...LAPTOP, motion: "reduce" });
  await run(walk.confirmAll, 1);
  const m = await run<{ end: boolean; still: boolean; running: number }>(walk.lastConfirmReduced);
  rows.push({ id: "13c", name: "reduced motion: the end lands at its final frame, nothing animating", pass: m.end && m.still, got: JSON.stringify(m) });
  report.push({ title: "13 · the end (S1)", rows });
}

// 8: contrast, at rest and late in the batch (Settle's wash then lies under the rail too), both themes
{
  const rows: Row[] = [];
  for (const theme of ["dark", "light"] as const) {
    for (const [when, leave] of [
      ["at rest", 5],
      ["late in the batch", 1],
    ] as const) {
      await fresh({ ...LAPTOP, theme });
      await run(walk.confirmAll, leave);
      await Bun.sleep(1500);
      const c = await run<{ texts: number; failsPlain: string[]; failsUnderWash: string[]; marksUnder3: string[]; marksMin: number }>(walk.measure);
      rows.push({ id: `8 ${theme} ${when}`, name: `text 4.5:1 on its ground and under the wash's peak; marks 3:1 (${c.texts} texts)`, pass: !c.failsPlain.length && !c.failsUnderWash.length && !c.marksUnder3.length, got: [...c.failsPlain, ...c.failsUnderWash.map((x) => `wash ${x}`), ...c.marksUnder3.map((x) => `mark ${x}`)].join("; ") || `marks min ${c.marksMin}` });
    }
  }
  report.push({ title: "8 · contrast", rows });
}

// the strip (Tube above .A): no leader, toast or dialog crosses it, at 1440 and at 390
{
  const rows: Row[] = [];
  const crossing = `(() => { const t = document.querySelector(".runw .tube").getBoundingClientRect();
    const hit = (r) => r.width && r.height && r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top;
    const parts = [...document.querySelectorAll(".A-lead path, .A-lead circle, #toast, #help, #hist, .B-ovl:not([hidden])")];
    return parts.filter((e) => hit(e.getBoundingClientRect())).map((e) => e.id || e.getAttribute("class") || e.tagName); })()`;
  for (const l of [LAPTOP, PHONE]) {
    const seen: string[] = [];
    await fresh(l);
    seen.push(...(await evaluate<string[]>(crossing)));
    await key("ArrowUp");
    await Bun.sleep(900);
    seen.push(...(await evaluate<string[]>(crossing)));
    await key("Enter", { metaKey: true });
    await Bun.sleep(900);
    seen.push(...(await evaluate<string[]>(crossing)));
    await key("z", { metaKey: true });
    await Bun.sleep(500);
    seen.push(...(await evaluate<string[]>(crossing)));
    await key("Escape");
    rows.push({ id: `strip ${l.w}`, name: "nothing crosses the strip: leader at rest and focused, toast, undo history", pass: !seen.length, got: seen.join(", ") });
  }
  report.push({ title: "the strip", rows });
}

// 12: the Docket's box at the end, 424 × 84 at 1440 and 342 × 84 at 390, radius 22
{
  const rows: Row[] = [];
  for (const [l, w] of [
    [LAPTOP, 424],
    [PHONE, 342],
  ] as const) {
    await fresh(l);
    await run(walk.confirmAll, 0);
    const b = await evaluate<{ w: number; h: number; r: string }>(`(() => { const d = document.querySelector("#end .dk"); return { w: d.offsetWidth, h: d.offsetHeight, r: getComputedStyle(d).borderTopLeftRadius }; })()`);
    rows.push({ id: `12 docket ${l.w}`, name: `the Docket is ${w} × 84, radius 22`, pass: b.w === w && b.h === 84 && b.r === "22px", got: JSON.stringify(b) });
  }
  report.push({ title: "12 · the end's Docket", rows });
}

// 8 and 12: the captures
if (shots) {
  mkdirSync(shots, { recursive: true });
  for (const [w, h, theme] of [
    [1440, 900, "dark"],
    [1440, 900, "light"],
    [1024, 768, "dark"],
    [1024, 768, "light"],
    [390, 844, "dark"],
    [390, 844, "light"],
  ] as const) {
    const l = { w, h, theme };
    await fresh(l);
    await shot(`b-start-${w}-${theme}`);
    await run(walk.confirmAll, 3);
    await shot(`b-mid-${w}-${theme}`);
    await open("/bills/review?bill=B-435", l);
    await shot(`b-435-${w}-${theme}`);
    await run(walk.confirmAll, 0);
    await shot(`b-end-${w}-${theme}`);
  }
  await fresh({ ...LAPTOP, motion: "reduce" });
  await run(walk.confirmAll, 3);
  await shot("b-mid-rm-1440-dark");
  for (const theme of ["dark", "light"] as const) {
    await fresh({ ...LAPTOP, theme }, "batch=pages&bill=B-436");
    await shot(`r3-B-436-1440-${theme}`);
    await fresh({ ...LAPTOP, theme }, "batch=pages&bill=B-437");
    await evaluate(`document.querySelector(".A-hero").click()`);
    await shot(`r3-B-437-total-1440-${theme}`);
    await fresh({ ...PHONE, theme }, "batch=pages&bill=B-437");
    await shot(`r3-col-390-${theme}`);
    await evaluate(`document.querySelector(".B-hero .crop, .B-cell .crop")?.click()`);
    await shot(`r3-view-390-${theme}`);
    for (const l of [
      { ...LAPTOP, theme },
      { ...PHONE, theme },
    ]) {
      // three steps: confirm B-431, take B-432's date, confirm B-432; then the undo history with one and with three
      await fresh(l);
      await run(walk.confirmAll, 4);
      await key("1");
      await Bun.sleep(400);
      await run(walk.confirmAll, 3);
      await key("z", { metaKey: true });
      await shot(`r3-ledger-n1-${l.w}-${theme}`);
      await key("z", { metaKey: true });
      await key("z", { metaKey: true });
      await shot(`r3-ledger-n3-${l.w}-${theme}`);
    }
  }
}

// ---------- the report ----------
let failed = 0;
for (const { title, rows } of report) {
  const bad = rows.filter((r) => !r.pass);
  failed += bad.length;
  console.log(`${title}: ${rows.length - bad.length}/${rows.length}`);
  for (const r of bad) console.log(`  FAIL ${r.id} ${r.name}\n       got: ${r.got}`);
}
console.log(errors.length ? `console errors: ${errors.length}\n  ${[...new Set(errors)].join("\n  ")}` : "console errors: 0");
sock.close();
chrome.kill();
process.exit(failed || errors.length ? 1 : 0);
