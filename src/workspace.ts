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

export async function fileInfo(
  path: string,
): Promise<Deno.FileInfo | undefined> {
  try {
    return await Deno.lstat(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

export async function ancestorDirectories(from: string): Promise<string[]> {
  const directories: string[] = [];
  let directory = await Deno.realPath(from);
  for (;;) {
    directories.push(directory);
    if (
      await workspaceMarker(directory)
    ) return directories;
    const parent = await Deno.realPath(`${directory}/..`);
    if (parent === directory) return directories;
    directory = parent;
  }
}

async function workspaceMarker(directory: string): Promise<boolean> {
  return !!(await fileInfo(`${directory}/deno.json`) ??
    await fileInfo(`${directory}/deno.jsonc`) ??
    await fileInfo(`${directory}/.git`));
}

export async function workspaceRoot(from: string): Promise<string> {
  const directories = await ancestorDirectories(from);
  const last = directories.at(-1);
  if (last && await workspaceMarker(last)) return last;
  return Deno.realPath(from);
}

export function withinWorkspace(path: string, root: string): boolean {
  return path === root ||
    path.startsWith(root.endsWith("/") ? root : root + "/");
}

export function resolveWorkspacePath(
  directory: string,
  relative: string,
  root: string,
): string {
  const parts = directory.split("/").filter(Boolean);
  for (const part of relative.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  const path = "/" + parts.join("/");
  if (!withinWorkspace(path, root)) {
    throw new VerificationError(
      "dependencies",
      `Import path escapes the workspace: ${relative}.`,
    );
  }
  return path;
}

export async function regularPath(path: string): Promise<boolean> {
  return !!(await fileInfo(path))?.isFile && await Deno.realPath(path) === path;
}
