//! Checks the identity shown beside the sidebar connection indicator.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { AccountAvatar } from "./AccountAvatar";

it("shows only the bound account's secure picture without leaking the client URL", () => {
  const account = { bound: true, email: "bob@example.com", avatar_url: "https://example.com/avatar" };
  const html = renderToStaticMarkup(<AccountAvatar account={account} />);
  expect(html).toContain('<img');
  expect(html).toContain('src="https://example.com/avatar"');
  expect(html).toContain('referrerPolicy="no-referrer"');
  expect(renderToStaticMarkup(<AccountAvatar account={{ ...account, bound: false }} />)).toBe("Q");
  expect(renderToStaticMarkup(<AccountAvatar account={{ ...account, avatar_url: "http://example.com/a" }} />)).toBe("B");
});
