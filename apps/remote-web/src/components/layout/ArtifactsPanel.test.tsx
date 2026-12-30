//! Verifies artifact extraction, sandboxed iframe isolation, and review feedback formatting.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { TranscriptRow } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

import {
  ArtifactsPanel,
  buildArtifactSrcDoc,
  extractArtifacts,
  formatArtifactFeedback,
} from "./ArtifactsPanel";

describe("ArtifactsPanel", () => {
  it("extracts HTML, SVG, Markdown, and code artifacts from assistant messages and ignores human/tool rows", () => {
    const rows: TranscriptRow[] = [
      { key: "h1", kind: "human", text: "```html\n<p>ignored user block</p>\n```" },
      { key: "t1", kind: "tool", tool: { command: "echo hi", output: "hi" } },
      {
        key: "a1",
        kind: "assistant",
        blocks: [
          { kind: "code", info: "html", text: "<html><head><title>Landing</title></head><body><h1>Hi</h1></body></html>" },
          { kind: "code", info: "xml", text: "<svg viewBox=\"0 0 10 10\"><title>Badge</title><circle cx=\"5\" cy=\"5\" r=\"4\"/></svg>" },
          { kind: "code", info: "markdown", text: "# Release Notes\n\n- Fixed heartbeat" },
          { kind: "code", info: "ts", text: "// src/math.ts\nexport const add = (a: number, b: number) => a + b;" },
          { kind: "code", info: "txt", text: "   " },
        ],
      },
      {
        key: "a2",
        kind: "assistant",
        text: "Preview:\n```svg\n<svg><rect width=\"8\" height=\"8\"/></svg>\n```",
      },
    ];

    const artifacts = extractArtifacts(rows);
    expect(artifacts).toHaveLength(5);
    expect(artifacts.map((a) => [a.kind, a.title])).toEqual([
      ["html", "Landing"],
      ["svg", "Badge"],
      ["markdown", "Release Notes"],
      ["code", "src/math.ts"],
      ["svg", "SVG #5"],
    ]);
  });

  it("wraps SVG and partial HTML into self-contained preview documents while preserving full HTML docs", () => {
    const svgDoc = buildArtifactSrcDoc({
      id: "1",
      kind: "svg",
      lang: "svg",
      title: "Icon",
      content: "<svg><circle r=\"5\"/></svg>",
      rowKey: "a1",
    });
    expect(svgDoc).toContain("<!doctype html>");
    expect(svgDoc).toContain("<svg><circle r=\"5\"/></svg>");

    const snippetDoc = buildArtifactSrcDoc({
      id: "2",
      kind: "html",
      lang: "html",
      title: "Card",
      content: "<div class=\"card\">Hello</div>",
      rowKey: "a1",
    });
    expect(snippetDoc).toContain("<!doctype html>");
    expect(snippetDoc).toContain("<div class=\"card\">Hello</div>");

    const fullDoc = "<!DOCTYPE html><html><body>Full</body></html>";
    expect(
      buildArtifactSrcDoc({
        id: "3",
        kind: "html",
        lang: "html",
        title: "Full",
        content: fullDoc,
        rowKey: "a1",
      }),
    ).toBe(fullDoc);
  });

  it("formats artifact review feedback with artifact metadata for the agent", () => {
    const formatted = formatArtifactFeedback(
      {
        id: "a1:0",
        kind: "html",
        lang: "html",
        title: "Dashboard",
        content: "<div></div>",
        rowKey: "a1",
      },
      "Increase contrast on the primary button",
    );
    expect(formatted).toContain("Dashboard");
    expect(formatted).toContain("html");
    expect(formatted).toContain("Increase contrast on the primary button");
  });

  it("renders a sandboxed iframe without allow-same-origin for HTML/SVG previews and shows feedback input", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.locale = "en";
      state.online = true;
      state.rows = [
        {
          key: "a1",
          kind: "assistant",
          blocks: [{ kind: "code", info: "html", text: "<h1>Preview Widget</h1>" }],
        },
      ];

      const html = renderToStaticMarkup(<ArtifactsPanel zh={false} />);
      expect(html).toContain("<iframe");
      expect(html).toContain('sandbox="allow-scripts"');
      expect(html).not.toContain("allow-same-origin");
      expect(html).toContain("Send notes");
    } finally {
      Object.assign(state, before);
    }
  });

  it("renders an empty state when the conversation contains no artifacts", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.locale = "en";
      state.rows = [{ key: "h1", kind: "human", text: "hello" }];
      const html = renderToStaticMarkup(<ArtifactsPanel zh={false} />);
      expect(html).toContain("No previewable artifacts yet");
    } finally {
      Object.assign(state, before);
    }
  });
});
