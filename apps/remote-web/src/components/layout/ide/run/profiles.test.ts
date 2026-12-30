//! Verifies project run targets, safe argument boundaries and clickable tool locations.
import { it, expect } from "vitest";
import { profiles, instantiate, parseLocation } from "./profiles";
import { packageArgs } from "./packages";
import { build, launchArguments } from "../debug/targets";
const info = {
  manifests: ["package.json", "pnpm-lock.yaml"],
  package: { scripts: { test: "node --test", build: "vite build", dev: "vite" } },
  binary: "E:\\build\\p.exe",
};

it("exposes each package script and chooses the lockfile's package manager", () => {
  const items = profiles(info, "main.ts", true);
  expect(items.find((p) => p.name === "pnpm run dev")).toMatchObject({
    program: "pnpm",
    args: ["run", "dev"],
  });
  expect(items.find((p) => p.kind === "test")?.args).toEqual(["run", "test"]);
  expect(items.find((p) => p.kind === "install")?.program).toBe("pnpm");
  expect(items.find((p) => p.adapter === "node")?.args).toEqual(["main.ts"]);
});
it("the same TypeScript loader is used for run and debug without changing ordinary JavaScript", () => {
  const installed = { ...info, tsx: "file:///E:/local%20tools/tsx/dist/loader.mjs" };
  for (const path of ["game.ts", "game.tsx", "game.jsx", "game.mts", "game.cts"]) {
    const profile = profiles(installed, path, false)[0];
    expect(profile.args).toEqual(["--import", installed.tsx, path]);
    expect(launchArguments("E:/project", profile)).toMatchObject({
      runtimeArgs: ["--import", installed.tsx],
      args: [],
    });
  }
  expect(profiles(installed, "game.js", false)[0].args).toEqual(["game.js"]);
});
it("creates runnable and debuggable targets for the active file without passing through a shell", () => {
  for (const [file, command, adapter] of [
    ["app.py", "python", "python"],
    ["lib/a.js", "node", "node"],
    ["one.rs", "rustc", "lldb"],
    ["main.go", "go", "go"],
    ["a.cpp", "clang++", "lldb"],
  ]) {
    const plan = profiles({ manifests: [], binary: info.binary }, file, true)[0];
    expect(plan).toMatchObject({ adapter });
    expect(plan.build?.program ?? plan.program).toBe(command);
  }
  const user = {
    name: "user",
    program: "node",
    args: ["$FILE$", "a & b", "$PROJECT_DIR$"],
    cwd: "src",
    kind: "run" as const,
  };
  expect(instantiate(user, "E:/demo", "some files/helloworld.js").args).toEqual([
    "some files/helloworld.js",
    "a & b",
    "E:/demo",
  ]);
});
it("handles package and standalone Python, Cargo and Go project tests and ignores malformed manifests", () => {
  expect(
    profiles({ manifests: ["Cargo.toml"], binary: "test" }, "src/main.rs", false).some(
      (p) => p.program === "cargo" && p.args.includes("test"),
    ),
  ).toBe(true);
  expect(
    profiles({ manifests: ["go.mod"], binary: "test" }, "", false).some(
      (p) => p.program === "go" && p.args.includes("test"),
    ),
  ).toBe(true);
  expect(
    profiles({ manifests: ["pyproject.toml"], binary: "test" }, "", false).find((p) => p.kind === "test")
      ?.args,
  ).toContain("pytest");
  expect(profiles({ manifests: [], binary: "test", package: { scripts: null } }, "", false)).toHaveLength(0);
});
it("executes nested scripts in the package that owns them and keeps debugger and stack locations relative to the project", () => {
  const nested = { ...info, cwd: "apps/ui", package: { ...info.package, devDependencies: { tsx: "4" } } };
  const items = profiles(nested, "apps/ui/src/index.ts", false);
  expect(items.find((p) => p.kind === "test")).toMatchObject({ cwd: "apps/ui", args: ["run", "test"] });
  expect(items.find((p) => p.kind === "install")).toMatchObject({ cwd: "apps/ui" });
  expect(items[0]).toMatchObject({ args: ["--import", "tsx", "src/index.ts"], cwd: "apps/ui" });
  expect(launchArguments("/project", items[0])).toMatchObject({
    cwd: "/project/apps/ui",
    program: "/project/apps/ui/src/index.ts",
    args: [],
    runtimeArgs: ["--import", "tsx"],
  });
  expect(parseLocation("/project", "src/index.ts:3:7: failed", "apps/ui")?.path).toBe("apps/ui/src/index.ts");
  expect(parseLocation("/project", "/project/src/index.ts:3:7: failed", "apps/ui")?.path).toBe(
    "src/index.ts",
  );
  expect(parseLocation("/project", "../private.ts:3:7: failed", "apps/ui")).toBeNull();
});
it("turns compiler and traceback locations into bounded source selections", () => {
  for (const line of [
    "src/test.ts(8,5): error TS1001",
    "E:\\repo\\src\\test.ts:8:5: error",
    "  at f (E:\\repo\\src\\test.ts:8:5)",
    '  File "E:\\repo\\src\\test.ts", line 8, in f',
  ]) {
    expect(parseLocation("E:/repo", line)).toMatchObject({
      path: "src/test.ts",
      range: { start: { line: 7 } },
    });
  }
  expect(parseLocation("E:/repo", "E:/outside/test.ts:8:5")).toBeNull();
  expect(parseLocation("E:/repo", "../outside/test.ts:3:5")).toBeNull();
});

it("builds the selected Cargo target and forwards only application arguments to LLDB", () => {
  const profile = profiles(
    { manifests: ["Cargo.toml"], binary: "unused", cargoBins: ["api", "cli"] },
    "src/bin/cli.rs",
    true,
  ).find((p) => p.name === "cargo run --bin cli");
  expect(profile).toBeDefined();
  const custom = { ...profile!, args: ["run", "--bin", "cli", "--", "some text"] };
  expect(build(custom)?.args).toEqual(["build", "--message-format=json-render-diagnostics", "--bin", "cli"]);
  expect(launchArguments("/project", custom, "/build/cli")).toMatchObject({
    args: ["some text"],
    program: "/build/cli",
  });
});
it("defaults to an entire Go package in module mode and uses a file outside a module", () => {
  const module = profiles(
    { manifests: ["go.mod"], binary: "unused", cwd: "app" },
    "app/cmd/server/main.go",
    true,
  )[0];
  expect(module.args).toEqual(["run", "./cmd/server"]);
  expect(launchArguments("/project", module)).toMatchObject({ program: "/project/app/cmd/server", args: [] });
  const single = profiles({ manifests: [], binary: "unused" }, "demo.go", true)[0];
  expect(launchArguments("/project", single)).toMatchObject({ program: "/project/demo.go", args: [] });
});
it("uses the right package manager and development group for each dependency operation", () => {
  expect(packageArgs("npm", "@scope/mylib@2", "add", true)).toEqual(["install", "@scope/mylib@2", "-D"]);
  expect(packageArgs("uv", "pytest", "remove", true)).toEqual(["remove", "pytest", "--dev"]);
  expect(packageArgs("cargo", "rand", "remove", true)).toEqual(["remove", "rand", "--dev"]);
  expect(packageArgs("go", "example.test/web", "remove", false)).toEqual(["get", "example.test/web@none"]);
  expect(packageArgs("python", "flask>=2", "add", false)).toEqual(["-m", "pip", "install", "flask>=2"]);
  for (const bad of [
    "-r",
    "../../tmp",
    "a; echo b",
    "@bad",
    "--verbose",
    "gap space",
    "https://user:password@host/x",
  ]) {
    expect(packageArgs("npm", bad, "add", false)).toBeNull();
  }
});
