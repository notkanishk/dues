// A page's foot as a person reads it (POLISH-finished-23dec item 2): each item one link with its Fine line, held
// together so a phone never tears them apart. Shared by the Home, Finished, payment and claim DOM tests.
export const footLinks = (host: ParentNode) =>
  [...host.querySelectorAll("footer.foot > *")].map((p) => {
    const a = p.querySelector("a");
    return [a?.textContent, a?.getAttribute("href"), p.querySelector(".fine")?.textContent];
  });
