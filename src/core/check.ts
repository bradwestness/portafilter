import { readMarkdown } from "../read-spec.ts";
import { VerificationError } from "../model.ts";
import { parseCore } from "./document.ts";

export interface CheckReport {
  passed: boolean;
  files_checked: number;
  diagnostics: { spec: string; line?: number; message: string }[];
}

async function documents(path: string): Promise<string[]> {
  const location = await Deno.lstat(path);
  if (location.isFile && path.endsWith(".v.md")) return [path];
  if (!location.isDirectory) {
    throw new Error("Expected a .v.md file or a directory.");
  }
  const paths: string[] = [];
  for await (const item of Deno.readDir(path)) {
    if (item.name.startsWith(".") || item.name === "node_modules") continue;
    if (item.isDirectory || (item.isFile && item.name.endsWith(".v.md"))) {
      paths.push(...await documents(`${path}/${item.name}`));
    }
  }
  return paths;
}

/** Check portable Core document structure without loading implementation artifacts. */
export async function checkCore(
  paths: readonly string[],
): Promise<CheckReport> {
  const report: CheckReport = {
    passed: false,
    files_checked: 0,
    diagnostics: [],
  };
  const files = new Set<string>();
  for (const path of paths) {
    try {
      for (const file of await documents(path)) files.add(file);
    } catch (error) {
      report.diagnostics.push({ spec: path, message: String(error) });
    }
  }
  if (!files.size && !report.diagnostics.length) {
    report.diagnostics.push({
      spec: paths.join(", "),
      message: "No .v.md files found.",
    });
  }
  for (const spec of [...files].sort()) {
    report.files_checked++;
    try {
      parseCore(await readMarkdown(spec));
    } catch (error) {
      report.diagnostics.push({
        spec,
        line: error instanceof VerificationError ? error.line : undefined,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  report.passed = report.diagnostics.length === 0;
  return report;
}
