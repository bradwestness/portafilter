import { parseCore } from "./core/document.ts";
import { type Capability, type Spec, VerificationError } from "./model.ts";
import { effectivePermissions } from "./permissions.ts";
import { parseSpec } from "./spec.ts";
import { directoryManifest, modulePaths } from "./workspace.ts";

async function entry(path: string): Promise<Deno.FileInfo | undefined> {
  try {
    return await Deno.lstat(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

function manifestPermissions(
  markdown: string,
  ceiling?: readonly Capability[],
): Capability[] {
  const parsed = parseCore(markdown);
  if (parsed.sections.length !== 1 || parsed.sections[0] !== "Permissions") {
    throw new VerificationError(
      "parse",
      "Directory manifests contain a single Permissions section.",
    );
  }
  const lines = markdown.split(/\r?\n/).map((text, index) => ({
    text: text.trim(),
    line: index + 1,
  }));
  const first = lines.findIndex(({ text }) => text === "## Permissions");
  const rules = lines.slice(first + 1).filter(({ text }) => text.length > 0);
  if (!rules.length) {
    throw new VerificationError("parse", "Directory permissions are empty.");
  }
  return effectivePermissions(rules, ceiling);
}

export async function inherited(
  path: string,
): Promise<Capability[] | undefined> {
  const { parent } = modulePaths(path);
  const chain: string[] = [];
  let directory = await Deno.realPath(parent || ".");
  for (;;) {
    const name = `${directory}/${directoryManifest}`;
    const manifest = await entry(name);
    if (manifest) {
      if (!manifest.isFile) {
        throw new VerificationError(
          "parse",
          "Directory manifests must be regular files.",
        );
      }
      chain.push(name);
    }
    const root = await entry(`${directory}/deno.json`) ??
      await entry(`${directory}/.git`);
    if (root) break;
    const above = await Deno.realPath(`${directory}/..`);
    if (above === directory) break;
    directory = above;
  }
  let ceiling: Capability[] | undefined;
  for (const path of chain.reverse()) {
    try {
      ceiling = manifestPermissions(await Deno.readTextFile(path), ceiling);
    } catch (error) {
      if (error instanceof VerificationError) {
        throw new VerificationError(
          error.stage,
          `${path}: ${error.message}`,
          error.line,
        );
      }
      throw error;
    }
  }
  return ceiling;
}

export async function readSpec(path: string): Promise<Spec> {
  const source = await Deno.readTextFile(path);
  return parseSpec(source, await inherited(path));
}
