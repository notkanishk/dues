import type { ExtractResult, Extractor } from "./extractor";

/** The canned Extractor (design §3): answers each read with the next result given, then repeats the last. */
export function canned(...results: [ExtractResult, ...ExtractResult[]]): Extractor {
  let next = 0;
  return { source: { name: "canned", model: "none", version: "0", family: "canned" }, extract: async () => results[Math.min(next++, results.length - 1)] };
}
