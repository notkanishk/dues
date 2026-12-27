// Bill review's behaviour walks (spec "Tests to add" 7, 8, 13), run in the page by scripts/review-walk.ts.
// Ported from the comp's selftest-laptop.js and selftest-phone.js: the ids match INVENTORY.md. The comp's walks read
// its state (window.__dues); here every check reads the DOM and every step is a key or a click, as a person would.
// Each function is sent to the page as source, so each stands alone: no imports, no closures over this module.

/** The laptop walk, at 1440 × 900 on a fresh load of B-431 (selftest-laptop.js). */
export async function laptop() {
  const out = [];
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
  const live = () => $("#live").textContent.trim();
  const pri = () => $("#vroot .btn.pri");
  const priT = () => pri()?.firstElementChild.textContent || "";
  const txt = (s) => ($(s)?.textContent || "").replace(/\s+/g, " ").trim();
  const ok = (id, name, pass, got) => out.push({ id, name, pass: !!pass, got: String(got ?? "").slice(0, 160) });
  const enter = () => {
    const p = pri();
    if (p && document.activeElement === p) p.click();
    else key("Enter");
  };
  const steady = new Set();
  const mark = () => {
    const r = pri()?.getBoundingClientRect();
    if (r) steady.add([Math.round(r.left), Math.round(r.width), Math.round(r.bottom)].join());
  };
  const camScale = () => new DOMMatrix(getComputedStyle($(".A-pane .cam")).transform).a;
  // the comp's state, read from what the screen shows
  const idx = () => Number(/^Bills (\d+) of \d+$/.exec(txt(".bar .cnt"))?.[1]) - 1;
  const focus = () => document.activeElement?.closest?.("[data-key]")?.dataset.key ?? null;
  const confirmed = (i) => /, confirmed$/.test($$(".bar .mk")[i]?.getAttribute("aria-label") || "");
  const editing = () => $("input.ed[name]")?.name ?? null;
  const pointing = () => priT() === "Cancel pointing";
  const fitPage = () => Math.abs(camScale() - 1) < 0.01;
  const done = () => !!$("#end");
  const rv = (k) => txt(`.row[data-key="${k}"] .rv`);
  // Cmd+Z opens the undo history (Q15) with the newest step chosen; Enter undoes it
  const undo = async () => {
    key("z", { metaKey: true });
    await wait(400);
    key("Enter");
    await wait(800);
  };
  // the single-key switch lives in the Keys dialog
  const singleKeys = async () => {
    $(".bar .q").click(); // "?" is a single key itself
    await wait(250);
    $("#help .sk input").click();
    await wait(100);
    key("Escape");
    $("#help")?.dispatchEvent(new Event("cancel", { cancelable: true }));
    await wait(250);
  };
  try {
    await wait(900);
    /* arrival */
    ok("A1", "arrives on B-431, clean: focus on the primary", idx() === 0 && focus() === "confirm" && document.activeElement === pri(), focus() + " / " + document.activeElement?.className);
    ok("A2", "primary says what Enter does", priT() === "Confirm bill · ₹18,643.42", priT());
    ok("A3", "hidden h1 names the bill", txt(".bar h1.sr") === "Review bill B-431", txt(".bar h1.sr"));
    ok("A4", "top bar (question A): \"Bills 1 of 5\" as plain text, no back link (the one link is the wordmark, Home); 5 marks, refs, keys button", txt(".bar .cnt") === "Bills 1 of 5" && $$(".bar a").map((a) => a.className).join() === "brand" && !$(".bar .bk") && $(".bar .cnt").tabIndex < 0 && $$(".bar .mk").length === 5 && txt(".bar .ids") === "B-431 · E-213" && !!$(".bar .q") && $(".bar .mk.cur")?.getAttribute("aria-current") === "true", txt(".bar .cnt") + " | " + $$(".bar .mk").length + " | " + txt(".bar .ids"));
    ok("A5", "rail order: vendor, hero (strip, total, evidence), date, bill number, GSTIN, Payment line", $$(".A-scroll .ft").map((e) => e.dataset.key).join() === "vendor,total,date,billNo,gstin" && !!$(".A-hero .strip .crop") && !!$(".A-scroll .pay"), $$(".A-scroll .ft").map((e) => e.dataset.key).join());
    ok("A6", "proof strip 72px over the read total; evidence line", $(".A-hero .strip .crop")?.clientHeight === 72 && txt(".A-hero .ev") === "On the page · same as you paid 14 Nov, UPI", $(".A-hero .strip .crop")?.clientHeight + " | " + txt(".A-hero .ev"));
    {
      const c = $(".A-hero .strip .crop").getBoundingClientRect();
      const bx = $(".A-hero .strip .bx.total").getBoundingClientRect();
      const h = $(".A-hero .hero").getBoundingClientRect();
      ok("A7", "D1: printed box ends 12px inside the strip; read total shares that edge (within 4px)", Math.abs(c.right - bx.right - 12) <= 3 && Math.abs(bx.right - h.right) <= 4, `strip-box ${Math.round(c.right - bx.right)} box-total ${Math.round(bx.right - h.right)}`);
    }
    ok("A8", "leader at rest: on, at 40% (dot), to the total", $(".A-lead").classList.contains("on") && $(".A-lead").classList.contains("dot") && !!$(".A-lead circle"), $(".A-lead").getAttribute("class"));
    ok("A9", "boxes: total box with tag, others quiet", !!$(".A-pane .bx.total") && $$(".A-pane .bx.other").length === 4 && ["Total", "TOTAL"].includes(txt(".A-pane .bx.total .tag")), $$(".A-pane .bx").map((e) => e.className).join(" | "));
    mark();
    /* S skip, K back */
    key("s");
    await wait(700);
    ok("K1", "S skips for later, said aloud", idx() === 1 && live().includes("Skipped B-431 for later"), live());
    key("k");
    await wait(700);
    ok("K2", "K goes back; arrival is announced", idx() === 0 && live() === "Bill B-431, ready to confirm", live());
    /* arrows walk the fields; camera goes to a located field; leader follows after it settles */
    key("ArrowUp");
    await wait(900);
    ok("K3", "Arrow up from the primary focuses GSTIN (one ring on the row)", focus() === "gstin" && $$("#vroot .ft.f").length === 1, focus() + " rings " + $$("#vroot .ft.f").length);
    ok("K4", "camera pans and zooms to the located field (scale 1 to 3)", camScale() > 1.05 && camScale() <= 3.01, camScale().toFixed(2));
    ok("K5", "leader goes to the focused box at full strength", $(".A-lead").classList.contains("on") && !$(".A-lead").classList.contains("dot"), $(".A-lead").getAttribute("class"));
    ok("K6", "focused box 2px and others dimmed", !!$(".A-pane .bx.f") && $$(".A-pane .bx.dim").length === 4, $$(".A-pane .bx.dim").length);
    key("z");
    await wait(500);
    ok("K7", "Z fits the page", fitPage(), camScale().toFixed(2));
    key("z");
    await wait(500);
    ok("K8", "Z again fits the field", camScale() > 1.05, camScale().toFixed(2));
    key("Escape");
    await wait(400);
    ok("K9", "Esc zooms out", fitPage(), camScale().toFixed(2));
    /* edit in place, Esc cancels */
    key("e");
    await wait(250);
    ok("E1", "E edits the focused value in place", editing() === "gstin" && document.activeElement?.matches('input.ed[name="gstin"]'), editing() + " / " + document.activeElement?.tagName);
    key("Escape");
    await wait(200);
    ok("E2", "Esc cancels the edit", editing() === null && $('.row[data-key="gstin"] .val')?.textContent === "00AAKCD4821M1ZR", editing() + " | " + $('.row[data-key="gstin"] .val')?.textContent);
    /* keys dialog: Run added PgDn/PgUp (Q12), so 14 rows */
    key("?");
    await wait(250);
    ok("H1", "? opens the Keys dialog (modal, 14 rows, single-key switch)", $("#help")?.open && $$("#help dt").length === 14 && !!$("#help .sk input") && txt("#help h2") === "Keys", $$("#help dt").length);
    $("#help").dispatchEvent(new Event("cancel", { cancelable: true })); // what Esc does to a modal dialog
    await wait(250);
    ok("H2", "Esc closes it and focus returns to the field", !$("#help") && focus() === "gstin", focus());
    await singleKeys();
    key("j");
    await wait(300);
    ok("H3", "single-key shortcuts off: J does nothing", idx() === 0, idx());
    await singleKeys();
    /* Cmd/Ctrl+Enter confirms a clean bill from anywhere; toast; arrival */
    mark();
    key("Enter", { metaKey: true });
    await wait(900);
    ok("C1", "Cmd+Enter confirms a clean bill from a field", confirmed(0) && idx() === 1, idx());
    ok("C2", 'toast "Confirmed B-431" with Undo, also in the live region with the arrival', !!$("#toast") && txt("#toast span") === "Confirmed B-431" && txt("#toast button") === "Undo" && live() === "Confirmed B-431. Bill B-432, 1 to check", live());
    {
      const t = $("#toast").getBoundingClientRect();
      const p = pri().getBoundingClientRect();
      const pane = $(".A-pane").getBoundingClientRect();
      ok("C3", "toast sits in the document pane, clear of the primary", t.right <= pane.right && (t.bottom <= p.top || t.right <= p.left), `toast ${Math.round(t.left)}-${Math.round(t.right)} pane right ${Math.round(pane.right)}`);
    }
    /* a Check stop with two candidates */
    ok("S1", "B-432 opens on its stop; primary takes 1", focus() === "date" && priT() === "Use 1 · 6 Nov 2026", focus() + " | " + priT());
    ok("S2", 'Check row: "Choose 1 or 2", state words, hint, two candidates', rv("date") === "Choose 1 or 2" && txt('.row[data-key="date"] .st') === "Check this" && $$('.row[data-key="date"] .cand').length === 2 && $('.row[data-key="date"]').matches(".stop.s-check.f"), txt('.row[data-key="date"] .r2'));
    ok("S3", "one dashed candidate box tagged 1/2 on the page", $$(".A-pane .bx.cd").length === 1 && txt(".A-pane .bx.cd .tag") === "1/2", txt(".A-pane .bx.cd .tag"));
    ok("S4", "mark for a bill with stops is named", $$(".bar .mk")[1].getAttribute("aria-label") === "B-432, has things to check" && $$(".bar .mk")[0].getAttribute("aria-label") === "B-431, confirmed", $$(".bar .mk")[1].getAttribute("aria-label"));
    mark();
    key("2");
    await wait(500);
    ok("S5", "2 takes candidate 2; a confirmed date far from the Payment keeps its line", rv("date") === "11 Jun 2026" && txt('.row[data-key="date"] .st').includes("148 days from when you paid") && $('.row[data-key="date"] .st').classList.contains("s-conflict"), rv("date") + " | " + txt('.row[data-key="date"] .st'));
    await undo();
    ok("U1", "Cmd+Z steps back one entry and names it", live().includes("Undone: date confirm, B-432") && $$('.row[data-key="date"] .cand').length === 2, live());
    /* pointing with the keyboard on a bill with a text layer */
    key("ArrowDown");
    key("ArrowDown");
    await wait(600);
    ok("P1", "a row with no value opens its second line with its actions", focus() === "gstin" && txt('.row[data-key="gstin"] .acts').includes("Point to it") && txt('.row[data-key="gstin"] .acts').includes("Not on the bill") && rv("gstin") === "Nothing read", focus() + " | " + txt('.row[data-key="gstin"] .r2'));
    key("l");
    await wait(500);
    const cap1 = txt(".A-pane .vw-cap");
    ok("P2", 'L starts pointing: caption, primary reads "Cancel pointing", words join the walk', pointing() && cap1.startsWith("Click the GSTIN on the bill, or click two corners around it") && cap1.includes("arrows to move, Enter to take") && cap1.endsWith("Esc to cancel") && document.activeElement?.matches(".it[data-ocr]"), cap1 + " | " + priT());
    ok("P3", "the caption is spoken and names the pane", live() === cap1 && $(".A-pane").getAttribute("aria-label") === cap1 && $(".A-pane").getAttribute("role") === "group", live());
    ok("P4", 'no "Point to it" is offered while pointing', !txt(".A-scroll").includes("Point to it"), "");
    const w0 = document.activeElement;
    key("ArrowRight");
    await wait(120);
    ok("P5", "arrows walk the printed words", document.activeElement !== w0 && document.activeElement?.matches(".it[data-ocr]"), document.activeElement?.textContent);
    key("Enter");
    await wait(400);
    ok("P6", "Enter takes the word; a word that is not a GSTIN is refused in words", !pointing() && live() === "That isn’t a GSTIN" && rv("gstin") === "Nothing read", live());
    key("l");
    await wait(300);
    key("Escape");
    await wait(300);
    ok("P7", "Esc ends pointing", !pointing(), priT());
    key("n");
    await wait(400);
    ok("N1", 'N marks an optional field "Not on the bill"', rv("gstin") === "Not on the bill" && focus() === "date", rv("gstin") + " / " + focus());
    /* Enter goes from stop to stop */
    enter();
    await wait(500);
    ok("S6", "Enter takes 1, then the primary confirms the bill", rv("date") === "6 Nov 2026" && focus() === "confirm" && priT() === "Confirm bill · ₹2,360.00", rv("date") + " | " + priT());
    mark();
    enter();
    await wait(900);
    ok("C4", "confirm announces the confirm and the next arrival", live() === "Confirmed B-432. Bill B-433, 2 to check" && idx() === 2, live());
    $("#toast button").click();
    await wait(800);
    ok("U2", "the toast's Undo reopens its own bill", idx() === 1 && !confirmed(1) && live().startsWith("Confirm undone") && !$("#toast"), live());
    enter();
    await wait(900);
    /* handwritten bill: no text layer, total not located and differing from the Payment */
    ok("X1", "no-text caption under the page", !$(".A-pane .vw-chip").hidden && txt(".A-pane .vw-chip") === "Dues can’t read text here." /* Q10 */, txt(".A-pane .vw-chip"));
    ok("X2", 'the strip is a "not found" slot that is a button to Point to it; hero left-aligned', $(".A-hero .strip .crop.slot")?.tagName === "BUTTON" && txt(".A-hero .strip .crop.slot > span").startsWith("Not found on the page · Point to it") && getComputedStyle($(".A-hero .B-read")).textAlign === "left", txt(".A-hero .strip .crop.slot > span"));
    ok("X3", "disagreement with the Payment in glyph and words; primary names the total", txt(".A-hero .ev") === "₹30.00 less than the ₹1,180.00 you paid · not found on page" && priT() === "Confirm total · ₹1,150.00" && $(".A-hero").matches(".stop.s-conflict"), txt(".A-hero .ev") + " | " + priT());
    ok("X4", "no leader and no box for a value that was not located", !$(".A-lead").classList.contains("on") && !$(".A-pane .bx.total"), $(".A-lead").getAttribute("class"));
    key("l");
    await wait(400);
    ok("X5", "pointing without a text layer: caption", txt(".A-pane .vw-cap").startsWith("Dues can’t read text here. Drag around the total, or click two corners, to mark it") && pointing(), txt(".A-pane .vw-cap"));
    enter();
    await wait(300);
    ok("X6", "R3-3: Enter while pointing cancels it and confirms nothing", !pointing() && !$(".A-hero").matches(".s-confirmed") && priT() === "Confirm total · ₹1,150.00", priT());
    key("l");
    await wait(400);
    {
      const page = $(".A-pane .page");
      const r = page.getBoundingClientRect();
      const tap = (fx, fy) => {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        page.dispatchEvent(new PointerEvent("pointerdown", { clientX: x, clientY: y, pointerId: 1, button: 0, bubbles: true, pointerType: "mouse" }));
        window.dispatchEvent(new PointerEvent("pointerup", { clientX: x, clientY: y, pointerId: 1, bubbles: true, pointerType: "mouse" }));
      };
      tap(0.6, 0.77);
      await wait(200);
      ok("X7", "first click sets a corner; the caption asks for the opposite one", !!$(".A-pane .vw-corner") && txt(".A-pane .vw-cap").startsWith("Click the opposite corner of the total"), txt(".A-pane .vw-cap"));
      tap(0.92, 0.84);
      await wait(400);
    }
    ok("X8", 'two clicks mark a region: status, "marked by you", a box, the value kept', live() === "Marked on the page. The value is unchanged" && txt(".A-hero .ev").includes("marked by you") && !!$(".A-pane .bx.you") && txt(".A-hero .hero").includes("1,150.00"), live() + " | " + txt(".A-hero .ev"));
    await undo();
    ok("U3", "Cmd+Z undoes the mark alone", live().includes("Undone: total mark, B-433") && !$(".A-pane .bx.you") && !txt(".A-hero .ev").includes("marked by you"), live());
    key("e");
    await wait(300);
    {
      const i = $('input.ed.big[name="total"]');
      ok("E3", "E on the total opens the big editor", !!i && document.activeElement === i, document.activeElement?.className);
      // typed as a person types: the field's own input handler regroups, Enter commits
      const type = (el, v) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      };
      type(i, "abc");
      i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await wait(300);
      ok("E4", "a bad amount is refused in words", live() === "Type an amount like 1,180.00" && editing() === "total", live());
      const j = $('input.ed.big[name="total"]');
      type(j, "1180");
      await wait(50);
      const grouped = j.value;
      j.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await wait(500);
      ok("E5", "typing regroups (1,180); Enter saves; the line says what is now true", grouped === "1,180" && txt(".A-hero .hero").includes("1,180.00") && txt(".A-hero .ev") === "Confirmed · same as you paid" && focus() === "date", grouped + " | " + txt(".A-hero .ev") + " | " + focus());
    }
    enter();
    await wait(400);
    mark();
    ok("S7", "the next stop, then the bill", priT() === "Confirm bill · ₹1,180.00" && focus() === "confirm", priT());
    enter();
    await wait(900);
    /* one file, two invoices */
    ok("M1", "segments for the invoices in the file, current marked", $$(".A-scroll .seg button").length === 2 && $(".A-scroll .seg button.on")?.getAttribute("aria-current") === "true" && txt(".A-scroll .seg button.on") === "Invoice 1 of 2 · p.1", txt(".A-scroll .seg"));
    ok("M2", 'tally line and "part of what you paid"', txt(".A-scroll .tally") === "₹6,490.00 + ₹3,186.00 = ₹9,676.00 same as you paid" && txt(".A-hero .ev") === "On the page · part of what you paid", txt(".A-scroll .tally") + " | " + txt(".A-hero .ev"));
    ok("M3", "page buttons on the document", $$(".A-pane .pages button").length === 2, txt(".A-pane .pages"));
    enter();
    await wait(900);
    ok("M4", "two candidates in two places: two dashed boxes, tagged 1 and 2", idx() === 4 && $$(".A-pane .bx.cd").length === 2 && priT() === "Use 1 · DRS-2611-0419", idx() + " | " + priT());
    {
      const row = $('.row[data-key="billNo"]').getBoundingClientRect();
      const foot = $(".A-foot").getBoundingClientRect();
      ok("M5", "R3-4: the stop and its candidates sit fully above the pinned footer", row.bottom <= foot.top + 1, `row bottom ${Math.round(row.bottom)} foot top ${Math.round(foot.top)}`);
    }
    enter();
    await wait(500);
    enter();
    await wait(900);
    /* end screen: the end's words and Docket are round 4's (Milled, not yet) */
    ok("Z1", "end screen: heading focused, count, inert way on, no toast", done() && txt("#end h1") === "All bills reviewed." && document.activeElement === $("#end h1") && txt("#end .dk-c") === "5 bills are ready to claim" && txt("#end .dk-t") === "Prepare claim" && $("#end .dk")?.getAttribute("aria-disabled") === "true" && !$("#toast"), txt("#end"));
    ok("Z2", "end screen is announced once", live().startsWith("All bills reviewed."), live());
    $('#end [data-act="undo"]').click();
    await wait(400);
    key("Enter");
    await wait(900);
    ok("Z3", '"Undo the last change" steps back out of the end screen', !done() && idx() === 4 && live().includes("Undone: bill confirm, B-435"), live());
    /* a confirmed bill: quiet, reopen on edit, undo confirm */
    for (let i = 0; i < 4; i++) {
      key("k");
      await wait(i < 3 ? 300 : 900);
    }
    ok("R1", 'a confirmed bill: "Next bill", one "Undo confirm" on the status line, tick boxes on the page', idx() === 0 && priT() === "Next bill" && txt(".A-foot .stat .lnk") === "Undo confirm" && $$(".A-pane .bx.conf").length === 5 && txt(".A-hero .ev") === "Confirmed · same as you paid", priT() + " | " + txt(".A-foot .stat"));
    $('.row[data-key="date"] .val').click();
    await wait(300);
    {
      const i = $('input.ed[name="date"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(i, "2026-11-15");
      i.dispatchEvent(new Event("input", { bubbles: true }));
      i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await wait(600);
    }
    ok("R2", 'ADR 0009: an edit reopens a confirmed bill; "Confirm again"', !confirmed(0) && live() === "Edited after confirming · confirm again" && priT() === "Confirm again · ₹18,643.42", live() + " | " + priT());
    ok("R3", 'a typed value not on the page: "differs from the document", the printed place kept with an ink box', txt('.row[data-key="date"] .st') === "Confirmed · differs from the document" && !!$('.A-pane .bx.conf[data-k="date"]'), txt('.row[data-key="date"] .st'));
    await undo();
    ok("R4", "Cmd+Z names the edit and restores the confirmed bill", live().includes("Undone: date edit, B-431") && confirmed(0) && priT() === "Next bill", live() + " | " + priT());
    $(".A-foot .stat .lnk").click();
    await wait(500);
    ok("R5", '"Undo confirm" puts the bill back to review', !confirmed(0) && live() === "Confirm undone" && priT() === "Confirm bill · ₹18,643.42", live() + " | " + priT());
    mark();
    ok("G1", "steady: the primary never moved (left, width, bottom) across " + steady.size + " sampled layouts", steady.size === 1, [...steady].join(" ; "));
    ok("G2", "no horizontal scroll in the rail; the hero fits its block", $(".A-scroll").scrollWidth <= $(".A-scroll").clientWidth && $(".A-hero .hero").getBoundingClientRect().right <= $(".A-hero").getBoundingClientRect().right, $(".A-scroll").scrollWidth + "/" + $(".A-scroll").clientWidth);
    /* the light (b · Settle): one segment per bill; confirmed ones lit and still; one glow, the bill on the bench if open */
    {
      const ts = $$(".runw .ts");
      const pass = ts.length === 5 && ts.every((e, i) => e.classList.contains("confirmed") === confirmed(i)) && $$(".runw .ts.lit:not(.confirmed)").length === (confirmed(idx()) ? 0 : 1) && $(".runw").getAttribute("aria-hidden") === "true";
      ok("L2", "Settle: a segment per bill; confirmed ones lit and still; one glow", pass, ts.map((e) => e.className).join());
    }
  } catch (e) {
    ok("ERR", "the walk threw", false, e.message + " @ after " + (out.at(-1)?.id || "start"));
  }
  return out;
}

/** T1 to T3: the screen states, each on a fresh load of B-431 with ?sim= (the comp's prototype switch). */
export async function laptopState(sim) {
  const $ = (s, r = document) => r.querySelector(s);
  const txt = (s) => ($(s)?.textContent || "").replace(/\s+/g, " ").trim();
  const pri = () => $("#vroot .btn.pri");
  const priT = () => pri()?.firstElementChild.textContent || "";
  const disabled = () => pri()?.disabled || pri()?.getAttribute("aria-disabled") === "true";
  await new Promise((r) => setTimeout(r, 900));
  if (sim === "reading")
    return { id: "T1", name: "still reading: skeleton, words, primary disabled", pass: !!$(".A-hero .hero-skel") && txt(".A-hero .ev") === "Reading the bill…" && disabled() && priT() === "Reading the bill…", got: txt(".A-hero .ev") + " | " + priT() };
  if (sim === "failed")
    return { id: "T2", name: "couldn't read: the line says what to do and the editor is open", pass: txt(".A-hero .ev") === "Couldn’t read this bill. Type the total; the page is on the left." && !!$("input.ed.big"), got: txt(".A-hero .ev") };
  return {
    id: "T3",
    name: "preview failed: placeholder on the pane and in the strip, primary disabled",
    pass: !$(".A-pane .vw-ph").hidden && txt(".A-pane .vw-ph") === "Preview unavailableOpen in paperless" && disabled() && priT() === "Confirm bill" && txt(".A-hero .strip .crop.slot > span") === "Preview unavailable",
    got: txt(".A-pane .vw-ph") + " | " + priT() + " | " + txt(".A-hero .strip .crop.slot > span"),
  };
}

/** The phone walk, at 390 × 844 on a fresh load of B-431 (selftest-phone.js). */
export async function phone() {
  const out = [];
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
  const live = () => $("#live").textContent.trim();
  const txt = (s) => ($(s)?.textContent || "").replace(/\s+/g, " ").trim();
  const ok = (id, name, pass, got) => out.push({ id, name, pass: !!pass, got: String(got ?? "").slice(0, 160) });
  const pri = () => $(".B-pin .btn.pri");
  try {
    await wait(900);
    ok("PH1", "one column, no rail; primary pinned, 56px, full width", !!$(".B-col") && !$(".A-main") && !$(".B-pin").hidden && pri().offsetHeight === 56 && Math.abs(pri().offsetWidth - (innerWidth - 32)) <= 1, pri().offsetHeight + "x" + pri().offsetWidth);
    ok("PH2", "order: vendor, hero crop 96 over the total, then one 44px crop per field", $$(".B-col .ft").map((e) => e.dataset.key).join() === "vendor,total,date,billNo,gstin" && $(".B-hero .crop").clientHeight === 96 && $$(".B-cell .crop").every((c) => c.clientHeight === 44), $$(".B-col .ft").map((e) => e.dataset.key).join() + " | " + $(".B-hero .crop").clientHeight);
    {
      const c = $(".B-hero .crop").getBoundingClientRect();
      const bx = $(".B-hero .bx.total").getBoundingClientRect();
      const h = $(".B-hero .hero").getBoundingClientRect();
      ok("PH3", "the total sits right, under its printed twin", getComputedStyle($(".B-hero .B-read")).textAlign === "right" && Math.abs(c.right - bx.right - 12) <= 3 && Math.abs(bx.right - h.right) <= 4, `strip-box ${Math.round(c.right - bx.right)} box-total ${Math.round(bx.right - h.right)}`);
    }
    // the bar's parts are clipped by its overflow, so their rects can lie: measure the overflow itself (round 2)
    const fits = () => $(".bar").scrollWidth <= $(".bar").clientWidth && $(".bar .marks").scrollWidth <= $(".bar .marks").clientWidth && [".cnt", ".ids", ".q"].every((s) => { const r = $(".bar " + s).getBoundingClientRect(), b = $(".bar").getBoundingClientRect(); return r.left >= b.left && r.right <= b.right && r.height <= 44 && r.top >= b.top; });
    ok("PH4", "top bar fits (question A): \"Bills 1 of 5\" in one line, no back link, marks 36x44, refs, keys", txt(".bar .cnt") === "Bills 1 of 5" && $(".bar .cnt").getClientRects().length === 1 && !$(".bar a, .bar .bk") && fits() && $(".bar .mk").offsetWidth === 36 && $(".bar .mk").offsetHeight === 44 && $(".bar .q").getBoundingClientRect().right <= innerWidth && $(".bar").scrollWidth <= $(".bar").clientWidth + 1, `${txt(".bar .cnt")} fits ${fits()} mk ${$(".bar .mk").offsetWidth}x${$(".bar .mk").offsetHeight} q.right ${Math.round($(".bar .q").getBoundingClientRect().right)} bar ${$(".bar").scrollWidth}/${$(".bar").clientWidth}`);
    $('.B-cell[data-key="date"] .crop').click();
    await wait(500);
    ok("PH5", "tapping a crop opens the whole bill as a modal overlay; the column is inert", !$(".B-ovl").hidden && $(".B-ovl").getAttribute("role") === "dialog" && $(".B-ovl").getAttribute("aria-label") === "Whole bill" && $(".B-scroll").inert && $(".B-ovl").contains(document.activeElement), document.activeElement?.textContent);
    $(".B-ovl-top .btn").click();
    await wait(400);
    ok("PH6", "Close returns focus to the screen (the primary, on a clean bill)", $(".B-ovl").hidden && !$(".B-scroll").inert && $("#vroot").contains(document.activeElement) && !$(".B-ovl").contains(document.activeElement), document.activeElement?.className);
    $('.B-cell[data-key="date"] .B-val').click();
    await wait(400);
    ok("PH7", 'D2: a focused clean cell offers "Edit" on its value line', txt('.B-cell[data-key="date"] .lnk.ed-in') === "Edit", txt('.B-cell[data-key="date"] .B-val'));
    key("j");
    await wait(900);
    // the build's grid is one column at every phone width, so the comp's `.wide` has no rule to carry: measured instead
    ok("PH8", "a Check field: one crop for the one place, two candidates, the cell spans the column", $('.B-cell[data-key="date"]').matches(".stop.s-check") && $('.B-cell[data-key="date"]').offsetWidth === $(".B-grid").clientWidth && $$('.B-cell[data-key="date"] .crop').length === 1 && $('.B-cell[data-key="date"] .crop').clientHeight === 56 && $$('.B-cell[data-key="date"] .cand').length === 2, [$('.B-cell[data-key="date"]').className, $$('.B-cell[data-key="date"] .crop').length, $('.B-cell[data-key="date"] .crop')?.clientHeight, $$('.B-cell[data-key="date"] .cand').length].join(" | "));
    ok("PH9", "R3-2: a field with nothing read or located is a named slot that points", txt('.B-cell[data-key="gstin"] .crop.slot > span') === "GSTIN · Point to it", txt('.B-cell[data-key="gstin"] .crop.slot > span'));
    ok("PH10", "the primary names the next action", txt(".B-pin .btn.pri span") === "Use 1 · 6 Nov 2026" && live() === "Bill B-432, 1 to check", txt(".B-pin .btn.pri span") + " | " + live());
    key("j");
    await wait(900);
    ok("PH11", "no text layer: the page on top, rows below, hero left-aligned", !$(".B-page").hidden && $$(".B-rows .row").length === 3 && $(".B-hero .B-read").classList.contains("L") && !$(".B-hero .crop"), $$(".B-rows .row").length);
    key("k");
    await wait(400);
    key("k");
    await wait(900);
    pri().click();
    await wait(700);
    {
      const t = $("#toast").getBoundingClientRect();
      const p = pri().getBoundingClientRect();
      const pin = $(".B-pin").getBoundingClientRect();
      ok("PH12", "R3-5: the toast sits in the room the pinned footer makes, above the primary; Undo 44px", !!$("#toast") && t.top >= pin.top && t.bottom <= p.top && $("#toast button").offsetHeight >= 44, `toast ${Math.round(t.top)}-${Math.round(t.bottom)} pin top ${Math.round(pin.top)} primary top ${Math.round(p.top)}`);
    }
    ok("PH13", "the confirm and the arrival are announced", live() === "Confirmed B-431. Bill B-432, 1 to check", live());
    ok("PH14", "no horizontal overflow at 390", document.documentElement.scrollWidth <= innerWidth && $(".B-scroll").scrollWidth <= $(".B-scroll").clientWidth, document.documentElement.scrollWidth + " / " + $(".B-scroll").scrollWidth);
  } catch (e) {
    ok("ERR", "the walk threw", false, e.message + " @ after " + (out.at(-1)?.id || "start"));
  }
  return out;
}

/** The phone's bar at 390 (round 2, P2): every mark 36 × 44 and unsquashed, "Bills N of M" whole, the Bill ref alone,
 *  nothing overflowing the bar. With twelve Bills the marks row scrolls, and walking to the last keeps its mark in view. */
export async function phoneBar() {
  const out = [];
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (k) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  const ok = (id, name, pass, got) => out.push({ id, name, pass: !!pass, got: String(got ?? "").slice(0, 160) });
  const bar = $(".bar"), marks = $(".bar .marks"), n = $$(".bar .mk").length;
  const cnt = $(".bar .cnt");
  const sizes = [...new Set($$(".bar .mk").map((m) => `${m.offsetWidth}x${m.offsetHeight}`))];
  const ids = $(".bar .ids");
  const shown = (e) => !!e && getComputedStyle(e).display !== "none" && e.getClientRects().length > 0;
  ok(`BAR1 ${n}`, `every mark 36x44, "Bills 1 of ${n}" whole on one line, the bar does not overflow`, sizes.join() === "36x44" && cnt.textContent === `Bills 1 of ${n}` && cnt.getClientRects().length === 1 && cnt.scrollWidth <= cnt.clientWidth && bar.scrollWidth <= bar.clientWidth, `${sizes} | ${cnt.textContent} ${cnt.scrollWidth}/${cnt.clientWidth} | bar ${bar.scrollWidth}/${bar.clientWidth}`);
  ok(`BAR2 ${n}`, "BR2: the bar names the Bill alone; its Expense is hidden", ids.innerText.trim() === $(".bar .mk.cur").dataset.ref && !shown($(".bar .ids .exp")), JSON.stringify(ids.innerText));
  if (n > 5) {
    // read afresh each time: the bar is drawn anew as the Bill on the bench changes
    const cur = () => $(".bar .mk.cur");
    const inView = () => { const m = cur().getBoundingClientRect(), r = $(".bar .marks").getBoundingClientRect(); return m.left >= r.left - 0.5 && m.right <= r.right + 0.5; };
    const seen = [];
    for (let i = 1; i < n; i++) {
      const was = cur().dataset.ref;
      key("j");
      for (let t = 0; t < 40 && cur().dataset.ref === was; t++) await wait(50);
      await wait(100);
      seen.push(inView());
    }
    const m = $(".bar .marks");
    ok("BAR3", `${n} Bills: the marks row scrolls, and the current mark stays in view to the last`, m.scrollWidth > m.clientWidth && m.scrollLeft > 0 && seen.every(Boolean) && cur().dataset.ref === $$(".bar .mk").at(-1).dataset.ref && $(".bar").scrollWidth <= $(".bar").clientWidth, `marks ${m.scrollWidth}/${m.clientWidth} left ${m.scrollLeft} | ${seen.map(Number).join("")} | cur ${cur().dataset.ref}`);
  }
  return out;
}

/** Where the Expense ref shows on the phone, besides the bar: the visible elements whose own text names it. */
export function expenseElsewhere(exp) {
  return [...document.querySelectorAll("body *")]
    .filter((e) => !e.closest(".bar") && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden" && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.includes(exp)))
    .map((e) => `${e.tagName.toLowerCase()}.${e.className}: ${e.textContent.trim().slice(0, 60)}`);
}

/** The bar's parts, where they sit: to tell that focusing the wordmark moves nothing. */
export function barRects() {
  return [...document.querySelectorAll(".bar > *")].map((e) => { const r = e.getBoundingClientRect(); return `${e.className}:${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}x${Math.round(r.height)}`; }).join(" ");
}

/** Confirms every bill from the current one on, by Enter: the walk to "late in the batch" and to the end. */
export async function confirmAll(leave) {
  const $ = (s) => document.querySelector(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const key = (k) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
  for (let n = 0; n < 40 && !$("#end"); n++) {
    const marks = [...document.querySelectorAll(".bar .mk")];
    const left = marks.filter((m) => !/, confirmed$/.test(m.getAttribute("aria-label") || "")).length;
    if (left <= leave) break;
    const p = $("#vroot .btn.pri");
    if (p && document.activeElement === p) p.click();
    else key("Enter");
    await wait(450);
  }
  return !!$("#end");
}

/**
 * 13 (S1): the last confirm keeps the tube and the room: the same nodes before and after, and no segment drawn below
 * full opacity at any frame of the arrival. Run with one bill left, focus on its primary.
 */
export async function lastConfirm() {
  const $$ = (s) => [...document.querySelectorAll(s)];
  const nodes = () => [document.querySelector(".review .room"), document.querySelector(".review .runw"), ...$$(".review .runw .ts")];
  const pri = () => document.querySelector("#vroot .btn.pri");
  const enter = () => (document.activeElement === pri() ? pri().click() : (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  // the last bill's stops first, so the next Enter is the last confirm
  for (let n = 0; n < 6 && !/^Confirm bill/.test(pri()?.textContent || ""); n++) {
    enter();
    await new Promise((r) => setTimeout(r, 450));
  }
  const before = nodes();
  let low = 1;
  let frames = 0;
  let run = true;
  const edge = () => Math.round($$(".review .runw .ts").at(-1).getBoundingClientRect().right);
  const from = edge();
  const rights = new Set();
  // laid-out sizes (transforms aside) of the strip and each segment, at every frame once the end is on screen
  const laidOut = new Set();
  const watch = () => {
    for (const e of $$(".review .runw .ts")) low = Math.min(low, Number(getComputedStyle(e).opacity));
    rights.add(edge());
    if (document.querySelector("#end")) laidOut.add([document.querySelector(".review .runw"), ...$$(".review .runw .ts")].map((e) => e.offsetWidth).join());
    frames++;
    if (run) requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
  enter();
  await new Promise((r) => setTimeout(r, 2500));
  run = false;
  const after = nodes();
  const to = edge();
  // round 3: the run-out moves: the tube's right edge passes through values between the bench's and the screen's
  const between = [...rights].filter((x) => x > from && x < to).length;
  return { end: !!document.querySelector("#end"), same: before.length === after.length && before.every((n, i) => n && n === after[i]), low, frames, segs: after.length - 2, from, to, between, layouts: laidOut.size };
}

/** The end with reduced motion: the room and the segments are at their final values on the first frame after the confirm. */
export async function lastConfirmReduced() {
  const room = document.querySelector(".review .room");
  const pri = () => document.querySelector("#vroot .btn.pri");
  const enter = () => (document.activeElement === pri() ? pri().click() : (document.activeElement || document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  for (let n = 0; n < 6 && !/^Confirm bill/.test(pri()?.textContent || ""); n++) {
    enter();
    await new Promise((r) => setTimeout(r, 450));
  }
  enter();
  // the confirm goes to the server first: the end's first frame is the first frame it is on screen
  for (let n = 0; n < 300 && !document.querySelector("#end"); n++) await new Promise((r) => requestAnimationFrame(r));
  await new Promise((r) => requestAnimationFrame(r));
  const css = (e) => getComputedStyle(e);
  // what the end moves: the wash, the strip running out to the screen's edge, each segment's place, width and light
  const frame = () => ({
    ww: css(room.querySelector(".wash")).width,
    strip: Math.round(document.querySelector(".review .runw").getBoundingClientRect().width),
    ts: [...document.querySelectorAll(".review .ts")].map((e) => `${Math.round(e.getBoundingClientRect().left)}/${Math.round(e.getBoundingClientRect().width)}/${css(e).opacity}`).join(),
  });
  const first = frame();
  const running = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.target?.closest?.(".runw,.room")).length;
  await new Promise((r) => setTimeout(r, 2000));
  const last = frame();
  return { end: !!document.querySelector("#end"), first, last, running, still: JSON.stringify(first) === JSON.stringify(last) && running === 0 };
}

/**
 * Contrast (parts/measure.js): every visible interface text on its ground, plain and as if the violet wash were at its
 * peak behind it; state glyphs, keys and tube segments at 3:1. The tokens live on `.review`, not on the document.
 */
export function measure() {
  const parse = (c) => {
    let m;
    if ((m = /^rgba?\(([^)]+)\)/.exec(c))) {
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p[3] ?? 1];
    }
    if ((m = /^color\(srgb ([^)]+)\)/.exec(c))) {
      const p = m[1].split(/[ /]+/).filter(Boolean).map(Number);
      return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1];
    }
    return [0, 0, 0, 0];
  };
  const over = (f, b) => {
    const a = f[3];
    return [f[0] * a + b[0] * (1 - a), f[1] * a + b[1] * (1 - a), f[2] * a + b[2] * (1 - a), 1];
  };
  const lum = (c) => {
    const f = (v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const x = lum(a);
    const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const review = document.querySelector(".review");
  const rs = getComputedStyle(review);
  const tok = (n) => rs.getPropertyValue(n).trim();
  const probe = document.createElement("i");
  review.append(probe);
  const col = (v) => {
    probe.style.color = v;
    return parse(getComputedStyle(probe).color);
  };
  const bg0 = col(tok("--bg"));
  const accent = col(tok("--accent"));
  const k = (Number.parseFloat(tok("--k")) / 100) * Number.parseFloat(tok("--hw"));
  const washed = over([accent[0], accent[1], accent[2], k], bg0);
  const ground = (el, base) => {
    const chain = [];
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) chain.unshift(e);
    let b = base;
    for (const e of chain) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) b = over(c, b);
    }
    return b;
  };
  const name = (e) => (e.closest("[data-key]")?.dataset.key ? "[" + e.closest("[data-key]").dataset.key + "] " : "") + e.tagName.toLowerCase() + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\s+/).join(".") : "");
  const texts = [...document.querySelectorAll("#vroot *, #end *, #toast *, #help *, #hist *")].filter((e) => !e.closest('.page,.sr,[aria-hidden="true"],[hidden]') && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && e.getClientRects().length && getComputedStyle(e).visibility !== "hidden");
  const rows = texts.map((e) => {
    const s = getComputedStyle(e);
    const fs = Number.parseFloat(s.fontSize);
    const big = fs >= 24 || (fs >= 18.66 && +s.fontWeight >= 700);
    const fg = parse(s.color);
    const g = ground(e, bg0);
    const gw = ground(e, washed);
    return { sel: name(e), text: e.textContent.trim().slice(0, 28), need: big ? 3 : 4.5, off: !!e.closest('[disabled],[aria-disabled="true"]'), plain: +ratio(over(fg, g), g).toFixed(2), wash: +ratio(over(fg, gw), gw).toFixed(2) };
  });
  const on = rows.filter((r) => !r.off);
  const marks = [...document.querySelectorAll(".review .g, .review .ts, #vroot .kh, #vroot .mk")]
    .filter((e) => e.getClientRects().length)
    .map((e) => {
      const s = getComputedStyle(e);
      const g = ground(e.parentElement, bg0);
      // a segment is told by its fill, or by its 1px --seg edge where it has one (ready and has-stops)
      const c = e.matches(".ts") ? (s.boxShadow !== "none" ? col(tok("--seg")) : parse(s.backgroundColor)) : e.matches(".kh") ? parse(s.borderTopColor) : parse(s.color);
      return { sel: name(e), r: +ratio(over(c, g), g).toFixed(2) };
    });
  probe.remove();
  return {
    texts: on.length,
    failsPlain: on.filter((r) => r.plain < r.need).map((r) => `${r.plain} ${r.sel} "${r.text}"`),
    failsUnderWash: on.filter((r) => r.wash < r.need).map((r) => `${r.wash} ${r.sel} "${r.text}"`),
    marksUnder3: marks.filter((m) => m.r < 3).map((m) => `${m.r} ${m.sel}`),
    marksMin: marks.length ? Math.min(...marks.map((m) => m.r)) : null,
  };
}
