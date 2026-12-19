import { readMarkdown } from "./read-spec.ts";
import { parseCore } from "./core/document.ts";
import {
  type BudgetLimit,
  type Capability,
  type OverflowMode,
  type SpecDocument,
  VerificationError,
} from "./model.ts";
import { parseLimits } from "./limits.ts";
import {
  effectivePermissionPolicy,
  type PermissionPolicy,
} from "./permissions.ts";
import { parseBindings, parseSpec } from "./spec.ts";
import {
  ancestorDirectories,
  directoryManifest,
  fileInfo,
  modulePaths,
} from "./workspace.ts";

export interface Manifest {
  permissions?: Capability[];
  permissionPolicy?: PermissionPolicy;
  overflow?: OverflowMode;
  budget?: BudgetLimit;
  bindings: Map<string, string>;
  manifests: string[];
}

async function manifests(path: string): Promise<Manifest> {
  const bindings = new Map<string, string>();
  const manifestPaths: string[] = [];
  let permissionPolicy: PermissionPolicy | undefined;
  let overflow: OverflowMode | undefined;
  let budget: BudgetLimit | undefined;
  const directories = await ancestorDirectories(
    modulePaths(path).parent || ".",
  );
  for (const directory of directories.reverse()) {
    const manifest = `${directory}/${directoryManifest}`;
    const file = await fileInfo(manifest);
    if (!file) continue;
    if (!file.isFile) {
      throw new VerificationError(
        "parse",
        "Directory manifests must be regular files.",
        1,
        undefined,
        manifest,
      );
    }
    manifestPaths.push(manifest);
    try {
      const { blocks } = parseCore(await readMarkdown(manifest));
      for (const { kind, heading, content } of blocks) {
        if (!content.length) {
          throw new VerificationError(
            "parse",
            `Empty ${kind} section.`,
            heading.line,
          );
        }
        if (kind === "Permissions") {
          permissionPolicy = effectivePermissionPolicy(
            content,
            permissionPolicy,
          );
        } else if (kind === "Limits") {
          const parsed = parseLimits(content, { overflow, budget });
          overflow = parsed.overflow;
          budget = parsed.budget;
        } else if (kind === "Bindings") {
          for (const [target, source] of parseBindings(content)) {
            bindings.set(target, source);
          }
        } else {
          throw new VerificationError(
            "parse",
            "Directory manifests support Permissions, Limits, and Bindings.",
            heading.line,
          );
        }
      }
    } catch (error) {
      if (error instanceof VerificationError) {
        throw new VerificationError(
          error.stage,
          `${manifest}: ${error.message}`,
          error.line,
          error.column,
          manifest,
        );
      }
      throw error;
    }
  }
  return {
    permissions: permissionPolicy?.capabilities,
    permissionPolicy,
    overflow,
    budget,
    bindings,
    manifests: manifestPaths,
  };
}

export async function inherited(path: string): Promise<Manifest> {
  return await manifests(path);
}

export async function readSpec(
  path: string,
  markdown?: string,
): Promise<SpecDocument> {
  const { permissions, overflow, budget, bindings } = await manifests(path);
  const document = parseSpec(
    markdown ?? await readMarkdown(path),
    permissions,
    overflow,
    false,
    budget,
  );
  return {
    ...document,
    bindings: new Map([...bindings, ...document.bindings]),
  };
}
