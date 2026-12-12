import { LAP_CH, LAP_ROOM, LAP_TUBE, PH_CH, PH_ROOM, PH_TUBE, WORDMARK } from "./markup";

// The approved login art as components: the wordmark (the drawn D, "ues", "ex machina"), and the D-shaped tube with
// its room of light, for the laptop frame (1440 × 900) and the phone frame (390 × 844). The static drawing is the
// approved markup verbatim (markup.ts); only the light that moves with the sign-in is drawn here.

/** "Dues ex machina": the drawn D, then "ues", then "ex machina". Sized by CSS per frame. */
export function Wordmark() {
  return (
    <svg className="logo nw" viewBox="0 0 747.15 135.44" role="img" aria-label="Dues ex machina" style={{ fontWeight: 500 }} dangerouslySetInnerHTML={{ __html: WORDMARK }} />
  );
}

const html = (__html: string) => ({ __html });
const Scribe = ({ d }: { d: string }) => <svg className="ch" width="1" height="1" overflow="visible" aria-hidden="true" dangerouslySetInnerHTML={html(d)} />;

// The Out run, foot to the bowl's two o'clock: what the light runs along when signing in. Full lengths: lap 1480.2,
// phone 781.1 (CSS --loop). Phase 1 lights its first 420 px, out of the pill, up and round the corner.
const LAP_OUT = "M200 616L200 278A28 28 0 0 1 228 250L1040 250A200 200 0 0 1 1238.05 422.17";
const PH_OUT = "M44 628L44 228A28 28 0 0 1 72 200L266 200A100 100 0 0 1 365.03 286.08";

/** The light that moves: the Out run (with its halo, and a full copy for reduced motion's strike) and the amber ember. */
function Light({ id, d, width, blur, halo, glow, ember }: { id: string; d: string; width: number; blur: [number, number]; halo: number; glow: string; ember: React.ReactNode }) {
  const run = (cls: string) => (
    <>
      <path className={`${cls}-halo`} d={d} stroke={glow} strokeWidth={width} strokeLinecap="round" filter={`url(#${id}-h)`} style={{ opacity: `calc(${halo}*var(--hw))` }} />
      <path className={`${cls}-run`} d={d} stroke="var(--lit)" strokeWidth={width} strokeLinecap="round" />
    </>
  );
  return (
    <>
      <defs>
        <filter id={`${id}-h`} filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <feGaussianBlur stdDeviation={blur[0]} />
        </filter>
        <filter id={`${id}-e`} filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
          <feGaussianBlur stdDeviation={blur[1]} />
        </filter>
      </defs>
      <g className="o-out">{run("o")}</g>
      <g className="o-full">{run("f")}</g>
      <g className="o-ember">{ember}</g>
    </>
  );
}

export function LapArt() {
  return (
    <div className="art lap" aria-hidden="true">
      <div className="room2">
        <div className="r-leave">
          <i className="wash" style={{ left: -250, top: 150, width: 900, height: 620, opacity: 0.8 }} />
          <i className="mat" style={{ opacity: 0.55, backgroundPosition: "20px 50px", maskComposite: "intersect", maskImage: "var(--edge),var(--edge-y),radial-gradient(230px 300px at 210px 430px,#000,rgba(0,0,0,.6) 45%,transparent 80%)" }} />
        </div>
        <div className="r-loop">
          <i className="wash" style={{ left: 60, top: -60, width: 1320, height: 1020, opacity: 0.85 }} />
          <svg width="1440" height="900" style={{ position: "absolute", inset: 0, opacity: "calc(.15*var(--hw))" }}>
            <filter id="lap-loop" filterUnits="userSpaceOnUse" x="0" y="0" width="1440" height="900">
              <feGaussianBlur stdDeviation="46" />
            </filter>
            <path d={LAP_OUT} stroke="var(--glow,var(--lit))" strokeWidth="84" fill="none" filter="url(#lap-loop)" />
          </svg>
          <i className="mat" style={{ opacity: 0.5, backgroundPosition: "20px 50px", maskComposite: "intersect", maskImage: "var(--edge),var(--edge-y),radial-gradient(760px 470px at 720px 450px,#000,rgba(0,0,0,.6) 50%,transparent 85%)" }} />
        </div>
      </div>
      <div className="room" dangerouslySetInnerHTML={html(LAP_ROOM)} />
      <svg className="bigd tube" width="1440" height="900" viewBox="0 0 1440 900" fill="none" strokeLinecap="round" dangerouslySetInnerHTML={html(LAP_TUBE)} />
      <svg className="bigd ov" width="1440" height="900" viewBox="0 0 1440 900" fill="none">
        <Light
          id="lap-ov"
          d={LAP_OUT}
          width={12}
          blur={[10, 8]}
          halo={0.35}
          glow="var(--glow,var(--lit))"
          ember={
            <>
              <path d="M467 650H471" stroke="var(--bg)" strokeWidth="13" />
              <path d="M467 650H471" stroke="var(--slot)" strokeWidth="13" />
              <path d="M456 650H467" stroke="var(--low)" strokeWidth="12" strokeLinecap="round" filter="url(#lap-ov-e)" style={{ opacity: "calc(.6*var(--hw))" }} />
              <path d="M456 650H467" stroke="var(--low)" strokeWidth="12" />
              <circle cx="456" cy="650" r="6" fill="var(--low)" />
            </>
          }
        />
      </svg>
      {LAP_CH.map((d) => (
        <Scribe key={d} d={d} />
      ))}
    </div>
  );
}

export function PhoneArt() {
  return (
    <div className="art ph" aria-hidden="true">
      <div className="room" dangerouslySetInnerHTML={html(PH_ROOM)} />
      <div className="room2">
        <div className="r-leave">
          <i className="wash" style={{ left: -260, top: 130, width: 620, height: 620, opacity: 0.8 }} />
          <i className="mat" style={{ opacity: 0.55, backgroundPosition: "20px 20px", maskComposite: "intersect", maskImage: "var(--edge),var(--edge-y),radial-gradient(150px 260px at 60px 420px,#000,rgba(0,0,0,.6) 45%,transparent 80%)" }} />
        </div>
        <div className="r-loop">
          <i className="wash" style={{ left: -140, top: 110, width: 680, height: 660 }} />
          <i className="mat" style={{ opacity: 0.5, backgroundPosition: "20px 20px", maskComposite: "intersect", maskImage: "var(--edge),var(--edge-y),radial-gradient(260px 330px at 200px 430px,#000,rgba(0,0,0,.6) 50%,transparent 85%)" }} />
        </div>
      </div>
      <svg className="bigd tube" width="390" height="844" viewBox="0 0 390 844" fill="none" strokeLinecap="round" dangerouslySetInnerHTML={html(PH_TUBE)} />
      <svg className="bigd ov" width="390" height="844" viewBox="0 0 390 844" fill="none">
        <Light
          id="ph-ov"
          d={PH_OUT}
          width={8}
          blur={[7, 7]}
          halo={0.4}
          glow="var(--lit)"
          ember={
            <>
              <path d="M260 660H263" stroke="var(--bg)" strokeWidth="9" />
              <path d="M260 660H263" stroke="var(--slot)" strokeWidth="9" />
              <path d="M252 660H260" stroke="var(--low)" strokeWidth="8" filter="url(#ph-ov-e)" style={{ opacity: "calc(.6*var(--hw))" }} />
              <path d="M252 660H260" stroke="var(--low)" strokeWidth="8" />
              <circle cx="252" cy="660" r="4" fill="var(--low)" />
            </>
          }
        />
      </svg>
      {PH_CH.map((d) => (
        <Scribe key={d} d={d} />
      ))}
    </div>
  );
}

/** The state's mark beside line 1: the approved clock (try again), or Argon's amber mark g-low (tell an admin). */
export function Mark({ kind }: { kind: "clock" | "low" }) {
  return kind === "clock" ? (
    <svg className="g" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <path d="M9 5.2V9.4L11.6 11" />
    </svg>
  ) : (
    <svg className="g" viewBox="0 0 16 16" aria-hidden="true" style={{ strokeWidth: 1.42 }}>
      <path d="M8 2.3l6.1 10.9H1.9z" />
      <path d="M8 6.7v3.4" />
    </svg>
  );
}
