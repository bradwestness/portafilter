import { VerificationError } from "./model.ts";

export const directoryManifest = "_directory.ts.v.md";
const isSpec = (path: string): boolean =>
  /\.(?:ts|js)\.v\.md$/.test(path) &&
  modulePaths(path).basename !== "_directory.ts";

async function directorySpecs(directory: string): Promise<string[]> {
  const specs: string[] = [];
  for await (const entry of Deno.readDir(directory)) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const path = directory === "." ? entry.name : `${directory}/${entry.name}`;
    if (entry.isDirectory) specs.push(...await directorySpecs(path));
    if (entry.isFile && isSpec(path)) specs.push(path);
  }
  return specs;
}

export async function collectSpecs(input: string): Promise<string[]> {
  const path = input.replace(/^\.\//, "").replace(/\/$/, "") ||
    (input.startsWith("/") ? "/" : ".");
  const stat = await Deno.lstat(path);
  if (stat.isDirectory) return await directorySpecs(path);
  if (stat.isFile && isSpec(path)) return [path];
  throw new VerificationError(
    "check",
    `Expected a directory or a .ts.v.md or .js.v.md file.`,
  );
}

export function modulePaths(
  path: string,
): { artifact: string; parent: string; basename: string } {
  const artifact = path.slice(0, -".v.md".length);
  const base = Math.max(artifact.lastIndexOf("/"), artifact.lastIndexOf("\\"));
  return {
    artifact,
    parent: artifact.slice(0, base + 1),
    basename: artifact.slice(base + 1),
  };
}
