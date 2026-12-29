//! Shares file identity across the explorer, editor tabs and language status.
import {
  FileCode2,
  Settings,
  FileText,
  FileJson,
  GitBranch,
  Info,
  Image,
  LockKeyhole,
  Container,
  Scale,
  Hash,
  Braces,
} from "lucide-react";

export function language(path: string) {
  if (/(^|[\\/])(?:dockerfile|containerfile)(?:\..*)?$/i.test(path)) return "Dockerfile";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (
    (
      {
        js: "JavaScript",
        jsx: "JSX",
        ts: "TypeScript",
        tsx: "TSX",
        css: "CSS",
        html: "HTML",
        htm: "HTML",
        json: "JSON",
        rs: "Rust",
        md: "Markdown",
        markdown: "Markdown",
        py: "Python",
        toml: "TOML",
        yaml: "YAML",
        yml: "YAML",
        sh: "Shell",
        bash: "Shell",
        zsh: "Shell",
        ps1: "PowerShell",
        go: "Go",
      } as Record<string, string>
    )[ext] ?? "Plain Text"
  );
}
export function IdeFile({ path }: { path: string }) {
  const name = path.split("/").pop()!.toLowerCase();
  const [Icon, tint] =
    name === "readme.md"
      ? [Info, "#4992b4"]
      : name.startsWith(".git")
        ? [GitBranch, "#758891"]
        : name.includes("docker")
          ? [Container, "#508ca5"]
          : name === "license"
            ? [Scale, "#aaa141"]
            : name.endsWith(".lock")
              ? [LockKeyhole, "#989da5"]
              : /\.(png|jpg|svg|webp)$/.test(name)
                ? [Image, "#9b73ac"]
                : ((
                    {
                      Rust: [Settings, "#b67354"],
                      Markdown: [FileText, "#4992b4"],
                      JSON: [FileJson, "#bc963d"],
                      Python: [FileCode2, "#4685aa"],
                      CSS: [Hash, "#9673c1"],
                      TypeScript: [Braces, "#3789c9"],
                      TSX: [Braces, "#33a0bd"],
                      JavaScript: [Braces, "#ce9b35"],
                      TOML: [Settings, "#74858c"],
                      YAML: [Settings, "#997fc1"],
                    } as Record<string, [typeof Info, string]>
                  )[language(path)] ?? [FileCode2, "#88919a"]);
  return <Icon size={15} strokeWidth={1.7} className="shrink-0" style={{ color: tint }} />;
}
