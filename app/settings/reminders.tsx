"use client";

// Reminders (reminders "Web Push delivery"; identity-access "Notification preferences"): this device's push on or off,
// and the daily time, which is the person's own on every device. Turning on asks the browser first; a no says how to allow it.
import { useEffect, useState } from "react";
import { act, pushOn, subscribePush, unsubscribePush } from "./actions";
import * as W from "./words";

/** The VAPID public key as the bytes pushManager.subscribe takes (base64url in, every browser's form out). */
const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const supported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const registration = () => navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready);

export function Reminders({ pushKey, nudgeAt, say }: { pushKey: string; nudgeAt: string; say: (text: string) => void }) {
  /** null until the browser has said whether this device is subscribed. */
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [time, setTime] = useState(nudgeAt);
  const [saved, setSaved] = useState(nudgeAt);

  // On only when this browser's subscription is stored for the signed-in person, not merely present in the browser.
  useEffect(() => {
    if (!supported()) return setOn(false);
    navigator.serviceWorker
      .getRegistration()
      .then((r) => r?.pushManager.getSubscription())
      .then((s) => (s && Notification.permission === "granted" ? pushOn(s.endpoint) : false))
      .then(setOn, () => setOn(false));
  }, []);

  const tell = (text: string, shown = "") => {
    setNote(shown);
    say(text);
  };
  const toggle = async (want: boolean) => {
    if (busy) return;
    if (!supported()) return tell(W.NO_PUSH, W.NO_PUSH);
    setBusy(true);
    try {
      if (want) {
        if ((await Notification.requestPermission()) !== "granted") return tell(W.BLOCKED, W.BLOCKED);
        const reg = await registration();
        const key = keyBytes(pushKey);
        // A subscription made with another key (the keys were changed) can't be sent to: end it and make a new one.
        let sub = await reg.pushManager.getSubscription();
        const made = sub?.options.applicationServerKey;
        if (sub && !(made && new Uint8Array(made).join() === key.join())) {
          await sub.unsubscribe();
          sub = null;
        }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
        if (!(await subscribePush(sub.toJSON()))) throw new Error("not stored");
      } else {
        const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
        if (sub) {
          await unsubscribePush(sub.endpoint);
          await sub.unsubscribe();
        }
      }
      setOn(want);
      tell(want ? W.REMINDERS_ON : W.REMINDERS_OFF);
    } catch {
      tell(W.PUSH_FAILED, W.PUSH_FAILED);
    } finally {
      setBusy(false);
    }
  };
  const saveTime = async () => {
    if (time === saved) return;
    const r = await act({ type: "UpdateProfile", nudgeAt: time }).catch(() => null);
    if (r?.ok) {
      setSaved(time);
      return tell(W.dailyAt(time));
    }
    tell(r?.said ?? W.PUSH_FAILED, r?.said ?? W.PUSH_FAILED);
  };

  return (
    <section className="region" id="reminders" aria-labelledby="reminders-h">
      <div className="hdr">
        <h2 className="hd" id="reminders-h">
          {W.REMINDERS}
        </h2>
      </div>
      <p className="fine lede">{W.REMINDERS_FINE}</p>
      <div className="plate">
        <label className="row rm">
          <span className="l1">{W.ON_THIS_DEVICE}</span>
          <input type="checkbox" role="switch" checked={!!on} disabled={on === null} aria-busy={busy || undefined} onChange={(e) => toggle(e.currentTarget.checked)} />
        </label>
        <label className="row rm">
          <span className="l1">{W.DAILY_AT}</span>
          <input type="time" className="tm" required value={time} onChange={(e) => setTime(e.currentTarget.value)} onBlur={saveTime} onKeyDown={(e) => e.key === "Enter" && saveTime()} />
        </label>
      </div>
      {note && <p className="fine rm-note">{note}</p>}
    </section>
  );
}
