//! Associates source extensions with local tools and LSP language identifiers.
export const servers = {
  typescript: {
    name: "TypeScript",
    command: "typescript-language-server",
    extensions: {
      ts: "typescript",
      tsx: "typescriptreact",
      mts: "typescript",
      cts: "typescript",
      js: "javascript",
      mjs: "javascript",
      cjs: "javascript",
      jsx: "javascriptreact",
    },
  },
  python: {
    name: "Pyright",
    command: "pyright-langserver",
    extensions: { py: "python", pyi: "python", pyw: "python" },
  },
  rust: { name: "rust-analyzer", command: "rust-analyzer", extensions: { rs: "rust" } },
  go: { name: "gopls", command: "gopls", extensions: { go: "go" } },
  cpp: {
    name: "clangd",
    command: "clangd",
    extensions: { cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hxx: "cpp", h: "cpp", c: "c", hh: "cpp" },
  },
};
export type Tool = keyof typeof servers;
export type Override = { program?: string; args?: string[] };
export type Language = { tool: Tool; id: string };
const languages = new Map<string, Language>();
for (const tool of Object.keys(servers) as Tool[]) {
  for (const [ext, id] of Object.entries(servers[tool].extensions)) languages.set(ext, { tool, id });
}
export const languageFor = (path: string) =>
  languages.get(path.slice(path.lastIndexOf(".") + 1).toLowerCase());
