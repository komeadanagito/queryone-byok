//! Checks the code and file labels supplied by the agent's Markdown renderer.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { extractArtifacts } from "../layout/ArtifactsPanel";
import { AssistantBlocks } from "./AssistantBlocks";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it("shows the language and filename from a fenced reply and keeps its exact source for review", () => {
  const text = 'fn main() {\n    println!("Hi");\n}\n';
  const blocks = [{ kind: "code", info: 'rust title="src/main example.rs"', text }];
  const html = renderToStaticMarkup(<AssistantBlocks blocks={blocks} />);
  expect(html).toContain("src/main example.rs");
  expect(html).toContain("rust");
  expect(html).toMatch(/<span[^>]+>fn<\/span>/);
  expect(html.match(/<code>([\s\S]+?)<\/code>/)?.[1].replace(/<[^>]+>/g, "").replaceAll("&quot;", '"')).toBe(text);
  expect(extractArtifacts([{ key: "a", kind: "assistant", blocks }])[0]).toMatchObject({
    lang: "rust", title: "src/main example.rs", content: text,
  });
});

it("keeps unrecognized fences inert and preserves blank lines and indentation", () => {
  const blocks = [{ kind: "code", info: "unknown title=<img>", text: "<script>\n\n    x\n</script>" }];
  const html = renderToStaticMarkup(<AssistantBlocks blocks={blocks} />);
  expect(html).toContain("&lt;img&gt;");
  expect(html).toContain("&lt;script&gt;\n\n    x\n&lt;/script&gt;");
  expect(html).not.toContain("<script>");
});

it("keeps versions and decimal values as text and links file references with line numbers", () => {
  const runs = ["1.3.1", "v2.0.0-rc.3", "98.6", "server.js:42", "src/view.tsx#L15", "Cargo.toml"]
    .map(text => ({ style: "code" as const, text }));
  const html = renderToStaticMarkup(<AssistantBlocks blocks={[{ kind: "paragraph", runs }]} />);
  expect(html.match(/<a [^>]*title="([^"]*)"/g)?.map(link => link.split('title="')[1].slice(0,-1))).toEqual([
    "server.js:42", "src/view.tsx#L15", "Cargo.toml",
  ]);
});

it.each([["python", "def"], ["javascript", "const"], ["typescript", "interface"]])(
  "highlights %s keywords even when the reply has no filename",
  (info, word) => {
    const html = renderToStaticMarkup(<AssistantBlocks blocks={[{ kind: "code", info, text: word + " sample" }]} />);
    expect(html).toMatch(new RegExp("<span[^>]+>" + word + "</span>"));
  },
);
