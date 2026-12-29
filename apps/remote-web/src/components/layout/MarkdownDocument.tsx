//! Renders the current editor snapshot without executing repository HTML.
import { useLayoutEffect, useMemo, useRef } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";
import type { Text } from "@codemirror/state";

export function MarkdownDocument({
  doc,
  save,
}: {
  doc: Text;
  save: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => host.current?.focus(), []);
  const html = useMemo(
    () =>
      DOMPurify.sanitize(
        marked.parse(doc.toString(), { async: false, gfm: true }),
        {
          ALLOWED_TAGS:
            "h1 h2 h3 h4 h5 h6 p div span strong em b i del s br hr pre code kbd blockquote ul ol li table thead tbody tr th td details summary a".split(
              " ",
            ),
          ALLOWED_ATTR: ["align", "title", "start", "colspan", "rowspan"],
          ALLOW_DATA_ATTR: false,
        },
      ),
    [doc],
  );
  return (
    <div
      ref={host}
      tabIndex={0}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          save();
        }
      }}
      className="min-h-0 flex-1 overflow-auto outline-none"
    >
      <article
        className="mx-auto max-w-3xl space-y-4 p-6 text-sm leading-6 [overflow-wrap:anywhere] [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-lg [&_h1]:border-b [&_h2]:border-b [&_h2]:pb-2 [&_h1]:pb-2 [&_h1]:font-semibold [&_h2]:font-semibold [&_h3]:font-semibold [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_code]:bg-muted [&_code]:rounded [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-6 [&_ol]:pl-6 [&_blockquote]:border-l-4 [&_blockquote]:pl-4 [&_td]:border [&_th]:border [&_td]:p-2 [&_th]:p-2 [&_th]:bg-muted"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
