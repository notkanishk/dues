import type { Notifier, Push } from "@/src/notify/notifier";

/** The recording Notifier (design §9 seam): devices per Claimant in memory; `sent` lists what reached a device. */
export function recordingNotifier() {
  const devices = new Map<string, Set<string>>();
  const sent: { claimantId: string; push: Push }[] = [];
  const notifier: Notifier = {
    async notify(claimantId, push) {
      if (!devices.get(claimantId)?.size) return "no_subscription";
      sent.push({ claimantId, push });
      return "sent";
    },
    async subscribe(claimantId, s) {
      devices.set(claimantId, (devices.get(claimantId) ?? new Set()).add(s.endpoint));
      return true;
    },
    async subscribed(claimantId, endpoint) {
      return !!devices.get(claimantId)?.has(endpoint);
    },
    async unsubscribe(claimantId, endpoint) {
      devices.get(claimantId)?.delete(endpoint);
    },
  };
  return { notifier, sent };
}
