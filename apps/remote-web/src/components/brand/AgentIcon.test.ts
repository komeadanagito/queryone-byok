//! Verifies vendor brand resolution for models used by Cursor, Claude Code, Codex, and Antigravity.
import { describe, expect, it } from "vitest";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentIcon, brandOf, ModelBrandIcon } from "./AgentIcon";

describe("model brand matching", () => {
  it("resolves primary model families accurately", () => {
    expect(brandOf("claude-opus-4-6")).toBe("claude");
    expect(brandOf("gpt-5.4")).toBe("openai");
    expect(brandOf("codex")).toBe("openai");
    expect(brandOf("gemini-3-pro")).toBe("gemini");
    expect(brandOf("deepseek-r1")).toBe("deepseek");
    expect(brandOf("qwen3-coder")).toBe("qwen");
    expect(brandOf("unknown-local-model")).toBeNull();
  });
});

it("recognizes WorkBuddy aliases without claiming unrelated model names", () => {
  for (const alias of ["Hy4", "Hy4 Flash (Free)", "Hy4.1 flash", "workbuddy/hy4-preview"]) {
    expect(brandOf(alias)).toBe("hunyuan");
  }
  expect(brandOf("Xiaomi MiMo-V2.6-Pro")).toBe("mimo");
  expect(brandOf("hybrid")).toBeNull();
  expect(brandOf("hy4other")).toBeNull();
});

it("renders full brand images instead of the client icon for WorkBuddy models", () => {
  for (const name of ["DeepSeek-V4-Pro", "GLM-5.4", "Hy4 Flash", "MiniMax-M4"]) {
    const html = renderToStaticMarkup(createElement(ModelBrandIcon, { names: [name], fallbackAgent: "cursor" }));
    expect(html).toContain("<img");
    expect(html).not.toContain("cursor.svg");
  }
});

it("uses WorkBuddy for its unbranded modes without hiding known models", () => {
  expect(brandOf("Auto", "WorkBuddy CN")).toBe("workbuddy");
  expect(brandOf("workbuddy-cn-auth/hy4flash-free", "Hy4 Flash")).toBe("hunyuan");
  expect(brandOf("workbuddy-cn-auth", "GLM-5.4")).toBe("zhipu");
});

it("shows OpenCode branding on its own sessions", () => {
  expect(renderToStaticMarkup(createElement(AgentIcon, {agent:"opencode"}))).toContain('alt="OpenCode"');
});

it("keeps session branding independent of the composer pet", () => {
  for (const [agent,logo] of Object.entries({cursor:"cursor",opencode:"opencode",claude_code:"claude-color",codex:"openai",antigravity:"antigravity"})) {
    const html = renderToStaticMarkup(createElement(AgentIcon, { agent }));
    expect(html).toContain(logo+".svg");
    expect(html).not.toContain(".png");
  }
});

it("keeps both composer modes and ignores unavailable themes", async () => {
  const { petOptions, petTheme } = await import("../../../../agent-avatars");
  expect(petOptions).toEqual(["pixel","still"]);
  petTheme.set("still");
  petTheme.set("missing");
  expect(petTheme.get()).toBe("still");
  petTheme.set("pixel");
});
