//! The desktop host alone owns the window wordmark.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Toolbar } from "./Toolbar";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it("places the project directly after macOS traffic lights without a second brand", () => {
  vi.stubGlobal("window", { frameElement: { ownerDocument: {
    documentElement: { dataset: { platform: "macos" } }, querySelector: () => null,
  } } });
  try {
    const noop = () => {};
    const html = renderToStaticMarkup(<Toolbar name="Example" root="/example" native zh
      terminal={false} chat toggleTerminal={noop} toggleChat={noop} search={noop} exit={noop} />);
    expect(html).not.toContain("q-wordmark");
    expect(html).toContain("padding-inline-start:80px");
    expect(html).toContain("Example");
  } finally {
    vi.unstubAllGlobals();
  }
});
