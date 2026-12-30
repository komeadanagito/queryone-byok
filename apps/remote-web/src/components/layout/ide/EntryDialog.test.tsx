//! Verifies the project tree uses an inline row for creating a new entry.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InlineEntry } from "./EntryDialog";

it("renders new files as an inline tree row instead of a dialog", () => {
  const html = renderToStaticMarkup(
    <InlineEntry kind="file" folder="" zh name="" change={() => {}} submit={() => {}} cancel={() => {}} />,
  );
  expect(html).toContain('data-inline-entry="file"');
  expect(html).toContain('aria-label="文件名"');
  expect(html).toContain('placeholder="文件名"');
  expect(html).not.toContain('role="dialog"');
});
