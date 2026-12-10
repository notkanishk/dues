import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Brand } from "./marks";

describe("the wordmark", () => {
  it("is the way Home: a link to /, named for a screen reader, its drawing hidden", () => {
    const html = renderToStaticMarkup(<Brand />);
    expect(html).toMatch(/^<a [^>]*href="\/"/);
    expect(html).toMatch(/^<a [^>]*class="brand"/);
    expect(html).toMatch(/^<a [^>]*aria-label="Dues, Home"/);
    expect(html).not.toMatch(/^<a [^>]*aria-hidden/);
    expect(html).toMatch(/<svg [^>]*aria-hidden="true"/);
  });
});
