//! Shares file identity across the explorer, editor tabs and language status.
import {
  FileCode2,
  Settings,
  FileJson,
  GitBranch,
  Info,
  Image,
  LockKeyhole,
  Scale,
  Hash,
  Braces,
} from "lucide-react";
import { isImagePreview } from "~/lib/utils";

export function language(path: string) {
  if (
    /(?:^|[\\/])(?:ts|js)config(?:\.[^\\/]+)?\.json$|(?:^|[\\/])\.vscode[\\/][^\\/]+\.json$|\.(?:jsonc|code-workspace)$/i.test(
      path,
    )
  )
    return "JSONC";
  if (/(^|[\\/])cargo\.lock$/i.test(path)) return "TOML";
  if (/(^|[\\/])(?:dockerfile|containerfile)(?:\..*)?$/i.test(path)) return "Dockerfile";
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (
    (
      {
        js: "JavaScript",
        mjs: "JavaScript",
        cjs: "JavaScript",
        jsx: "JSX",
        ts: "TypeScript",
        mts: "TypeScript",
        cts: "TypeScript",
        tsx: "TSX",
        css: "CSS",
        html: "HTML",
        htm: "HTML",
        json: "JSON",
        rs: "Rust",
        md: "Markdown",
        markdown: "Markdown",
        py: "Python",
        pyi: "Python",
        pyw: "Python",
        c: "C",
        h: "C/C++",
        hpp: "C++",
        hh: "C++",
        hxx: "C++",
        cc: "C++",
        cpp: "C++",
        cxx: "C++",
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

export function PythonIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
      <path
        fill="#3574f0"
        fillRule="evenodd"
        d="M4.6 2.6C4.6 1.4 6 1 8 1s3.4.4 3.4 1.6V6c0 1-.8 1.6-1.8 1.6H6.2A2.5 2.5 0 0 0 3.7 10v1.3H2.6C1.5 11.3 1 10 1 8s.5-3.3 1.6-3.3H8V4H4.6ZM6 2.6a.65.65 0 1 0 1.3 0 .65.65 0 1 0-1.3 0"
      />
      <path
        fill="#ffb21e"
        fillRule="evenodd"
        d="M11.4 13.4C11.4 14.6 10 15 8 15s-3.4-.4-3.4-1.6V10c0-1 .8-1.6 1.8-1.6h3.4a2.5 2.5 0 0 0 2.5-2.5V4.7h1.1C14.5 4.7 15 6 15 8s-.5 3.3-1.6 3.3H8v.7h3.4Zm-1.4 0a.65.65 0 1 0-1.3 0 .65.65 0 1 0 1.3 0"
      />
    </svg>
  );
}

export function IdeFile({ path }: { path: string }) {
  const name = path.split("/").pop()!.toLowerCase();
  const type = language(path);
  if (type === "Python") return <PythonIcon />;
  if (type === "TOML")
    return (
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#548af7">
        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
        <path d="M5 5.5h6M8 6v5.5" strokeWidth="1.5" />
      </svg>
    );
  if (type === "Markdown" && name !== "readme.md")
    return (
      <svg
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="#7a9fe6"
        strokeWidth="1.8"
      >
        <path d="M1.8 12.5v-9L5 8l3.2-4.5v9M12.6 4v7m-2.5-2 2.5 3 2.5-3" strokeLinejoin="round" />
      </svg>
    );
  if (type === "Dockerfile")
    return (
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="#538af4">
        <path d="M1 8h10c1-1 1-2 1-3q2 1 2 3h2l-2 2h-2c-2 4-10 5-11-2ZM2 5h2v2H2zm3 0h2v2H5zm3 0h2v2H8zM5 2h2v2H5z" />
      </svg>
    );
  const [Icon, tint] =
    name === "readme.md"
      ? [Info, "#4992b4"]
      : name.startsWith(".git")
        ? [GitBranch, "#758891"]
        : name === "license"
          ? [Scale, "#aaa141"]
          : name.endsWith(".lock")
            ? [LockKeyhole, "#989da5"]
            : isImagePreview(name) || name.endsWith(".svg")
              ? [Image, "#9b73ac"]
              : ((
                  {
                    Rust: [Settings, "#b67354"],
                    JSON: [FileJson, "#bc963d"],
                    JSONC: [FileJson, "#bc963d"],
                    CSS: [Hash, "#9673c1"],
                    TypeScript: [Braces, "#3789c9"],
                    TSX: [Braces, "#33a0bd"],
                    JavaScript: [Braces, "#ce9b35"],
                    YAML: [Settings, "#997fc1"],
                  } as Record<string, [typeof Info, string]>
                )[type] ?? [FileCode2, "#88919a"]);
  return <Icon size={16} strokeWidth={1.6} className="shrink-0" style={{ color: tint }} />;
}
