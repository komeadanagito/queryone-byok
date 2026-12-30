//! Retains the invocation and the last error when process output exceeds the console budget.
import type { Program } from "./profiles";

export function commandLine({ cwd, program, args }: Program) {
  const argv = [program, ...args].map((arg) => (/[\s"]/.test(arg) ? JSON.stringify(arg) : arg));
  return (cwd ? "[" + cwd + "]\n" : "") + "› " + argv.join(" ") + "\n";
}

export function appendLog(log: string, text: string) {
  const output = log + text;
  const limit = 240000;
  const head = 4096;
  const omitted = "\n…\n";
  return output.length <= limit
    ? output
    : output.slice(0, head) + omitted + output.slice(head + omitted.length - limit);
}

export function outputLines(log: string) {
  const lines = log.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").split(/\r?\n/);
  return lines.length <= 2000 ? lines : [...lines.slice(0, 32), "…", ...lines.slice(-1967)];
}
