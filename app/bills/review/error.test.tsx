import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ErrorPage from "./error";

// The batch would not load: a full-screen message and a retry (build spec, States; Q6's words).
describe("/bills/review when the batch would not load", () => {
  it("says so in Q6's words and offers Try again", () => {
    const html = renderToStaticMarkup(<ErrorPage error={new Error("down")} retry={() => {}} />);
    expect(html).toContain("Couldn’t load your bills.");
    expect(html).toMatch(/<button[^>]*type="button"[^>]*>Try again<\/button>/);
    expect(html).not.toContain("down"); // never the error's own text
  });
  it("Try again asks for the segment again", () => {
    const retry = vi.fn();
    const find = (n: ReactNode): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null => {
      if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(n)) return Array.isArray(n) ? (n.map(find).find(Boolean) ?? null) : null;
      if (n.type === "button") return n;
      return find(n.props.children);
    };
    find(ErrorPage({ error: new Error("down"), retry }))?.props.onClick?.();
    expect(retry).toHaveBeenCalledOnce();
  });
});
