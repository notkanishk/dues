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

type Look = { w: number; h: number; theme: "dark" | "light"; motion?: "reduce" };
async function look({ w, h, theme, motion }: Look) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 720 });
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
async function press(k: "Tab" | "Enter") {
  const code = { Tab: 9, Enter: 13 }[k];
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, ...(k === "Enter" ? { text: "\r" } : {}) });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code });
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

// 13 (S1): the last confirm keeps the tube and the room, lit throughout; with reduced motion the end is simply there
{
  const rows: Row[] = [];
  await fresh(LAPTOP);
  await run(walk.confirmAll, 1);
  const r = await run<{ end: boolean; same: boolean; low: number; frames: number; segs: number }>(walk.lastConfirm);
  rows.push({ id: "13a", name: "the last confirm reaches the end on the same room, strip and segment nodes", pass: r.end && r.same && r.segs === 5, got: JSON.stringify(r) });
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
