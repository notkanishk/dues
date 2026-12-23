// Words Home and bill review share: a sentence as parts, said aloud, and "This also happens" (Home spec Q2).

/** A sentence as parts: plain words, an amount (Amount style) or a Dues number (Mono). */
export type Part = string | { readonly a: string } | { readonly m: string };
export type Line = readonly Part[];

/** The words of a line, as the live region says them. */
export const plain = (l: Line) => l.map((s) => (typeof s === "string" ? s : "a" in s ? s.a : s.m)).join("");
export const plainAll = (ls: readonly Line[]) => ls.map(plain).join(" ");
export const ALSO = "This also happens";
