//! Extracts the visible Codex composer, excluding history, panel content and placeholder hints.
import { imagePreviewBlob } from "~/transport/images";

export function draftThumbnail(encoded: string) {
  try {
    return URL.createObjectURL(imagePreviewBlob(encoded));
  } catch {
    return null;
  }
}

export function codexDraft(screen: string): string | null {
  const lines = screen.split("\n").map(line => line.trimEnd());
  const start = lines.map(line => /^\s*› /.test(line)).lastIndexOf(true);
  if (start < 0) return null;
  const footer = lines.findIndex((line, i) => i > start && /^\s+(?:gpt-|codex|o\d)[^·]*·/i.test(line));
  if (footer < 0) return null;
  const body = lines.slice(start, footer);
  if (body.slice(1).some(line => line && !/^  \S/.test(line))) return null;
  const draft = [body[0].replace(/^\s*› /, ""), ...body.slice(1).map(line => line.slice(2))].join("\n").trim();
  if (!draft || /^(Ask Codex to do anything|Try "|Explain this codebase|Write tests for |Implement |Find and fix a bug in |Summarize recent commits|Improve documentation in )/i.test(draft)) return null;
  return draft;
}
