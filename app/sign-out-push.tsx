"use client";

// Signing out turns this device's reminders off (reminders "Web Push delivery"): before any sign-out form goes, the
// browser's push subscription ends and its row in Dues is removed, so no push reaches a signed-out device. Whatever
// fails here, the sign-out still goes.
import { useEffect } from "react";
import { unsubscribePush } from "./settings/actions";

async function pushOff() {
  const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager.getSubscription();
  if (!sub) return;
  await unsubscribePush(sub.endpoint).catch(() => false);
  await sub.unsubscribe();
}

export function SignOutPush() {
  useEffect(() => {
    const onSubmit = (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement;
      if (form.getAttribute("action") !== "/auth/sign-out") return;
      e.preventDefault();
      pushOff()
        .catch(() => {})
        .finally(() => form.submit());
    };
    document.addEventListener("submit", onSubmit);
    return () => document.removeEventListener("submit", onSubmit);
  }, []);
  return null;
}
