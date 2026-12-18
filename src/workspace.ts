import { VerificationError } from "./model.ts";

export const specSuffix = ".ts.v.md";

async function directorySpecs(directory: string): Promise<string[]> {
  const specs: string[] = [];
  for await (const entry of Deno.readDir(directory)) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = directory === "." ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory) specs.push(...await directorySpecs(path));
    if (entry.isFile && path.endsWith(specSuffix)) specs.push(path);
  }
  return specs;
}

export async function collectSpecs(input: string): Promise<string[]> {
  const path = input.replace(/^\.\//, "").replace(/\/$/, "") ||
    (input.startsWith("/") ? "/" : ".");
  const stat = await Deno.lstat(path);
  if (stat.isDirectory) return await directorySpecs(path);
  if (stat.isFile && path.endsWith(specSuffix)) return [path];
  throw new VerificationError(
    "check",
    `Expected a directory or a ${specSuffix} file.`,
  );
}
