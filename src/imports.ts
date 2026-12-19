import {
  type VerifiedForeign,
  verifyForeignDependency,
} from "./attestations.ts";
import { enforceOverflowCeiling } from "./limits.ts";
import type { Unit } from "./graph.ts";
import {
  assertInterface,
  interfaceOverlay,
  resolveInterface,
  resolveNamedSpec,
} from "./interfaces.ts";
import {
  type Binding,
  type Capability,
  type Signature,
  type Spec,
  type SpecDocument,
  VerificationError,
} from "./model.ts";
import { regularPath, resolveWorkspacePath } from "./workspace.ts";
import { readSpec } from "./workspace-spec.ts";

export interface LinkedUnit {
  path: string;
  runnerModule: string;
  spec: Spec;
  fn: { signature: Signature };
}

export interface ImportLink<T extends LinkedUnit = Unit> {
  unit: T;
  boundary?: Spec;
  permissions: Capability[];
}

export interface LinkedModule<T extends LinkedUnit = Unit> {
  source: string;
  imports: Map<string, ImportLink<T>>;
  refinements: { unit: T; spec: Spec }[];
  bound: Set<string>;
}

type Load<T extends LinkedUnit> = (
  path: string,
  document?: SpecDocument,
) => Promise<T[]>;

export async function declaredImports(
  document: SpecDocument,
  directory: string,
  root: string,
  reports: ReadonlyMap<string, unknown> = new Map(),
) {
  const paths = new Map<string, SpecDocument["imports"][number]>();
  const foreign = new Map<string, VerifiedForeign>();
  const aliases = new Set<string>();
  const usedPaths = new Set<string>();
  for (const entry of document.imports) {
    const path = resolveWorkspacePath(directory, entry.path, root);
    if (usedPaths.has(path) || entry.alias && aliases.has(entry.alias)) {
      throw new VerificationError(
        "dependencies",
        "Duplicate spec import path or alias.",
        entry.line,
      );
    }
    usedPaths.add(path);
    if (/\.(?:ts|js)\.v\.md$/.test(path)) {
      if (!await regularPath(path)) {
        throw new VerificationError(
          "dependencies",
          `Expected a regular paired file at ${path}.`,
          entry.line,
        );
      }
      paths.set(path, entry);
    } else {
      const spec = document.functions[0];
      const dependency = await verifyForeignDependency(
        path,
        entry,
        spec?.permissions ?? [],
        spec?.overflow ?? "unbounded",
        { root, reports, active: new Set() },
      );
      foreign.set(path, dependency);
    }
    if (entry.alias) aliases.add(entry.alias);
  }
  const attestedDependencies = new Map([...foreign].map(([path, unit]) => [
    path,
    { unit, permissions: unit.permissions },
  ]));
  return { paths, foreign, attestedDependencies };
}

async function readImport(path: string): Promise<SpecDocument> {
  if (!await regularPath(path)) {
    throw new VerificationError(
      "dependencies",
      `Expected a regular paired file at ${path}.`,
    );
  }
  try {
    return await readSpec(path);
  } catch (error) {
    throw error instanceof VerificationError ? error.inSpec(path) : error;
  }
}

async function bindInterface(
  path: string,
  named: SpecDocument,
  consumer: SpecDocument,
): Promise<{ path: string; document: SpecDocument; overlays: Spec[] }> {
  const bound = consumer.bindings.get(named.title);
  if (!bound) {
    throw new VerificationError(
      "dependencies",
      `Unbound interface ${named.title}.`,
    );
  }
  const concrete = await resolveNamedSpec(path, bound);
  const document = await readImport(concrete);
  if (document.kind !== "Behavior" || document.title !== bound) {
    throw new VerificationError(
      "dependencies",
      `Binding for ${named.title} requires a Behavior named ${bound}.`,
    );
  }
  return {
    path: concrete,
    document,
    overlays: interfaceOverlay(document, named),
  };
}

function checkPermissionCeilings(
  unit: LinkedUnit,
  consumer: SpecDocument,
  allowed?: Capability[],
): void {
  const caller = consumer.functions[0];
  const permitted = caller?.permissions ?? [];
  enforceOverflowCeiling(
    unit.spec.overflow,
    caller?.overflow ?? "unbounded",
    "dependencies",
  );
  for (const capability of unit.spec.permissions) {
    if (
      !permitted.includes(capability) ||
      allowed && !allowed.includes(capability)
    ) {
      throw new VerificationError(
        "dependencies",
        `Import ${unit.path} widens permissions with ${capability}.`,
      );
    }
  }
}

function rewriteSource(
  source: string,
  edits: Map<number, { end: number; path: string }>,
): string {
  for (const [start, { end, path }] of [...edits].sort(([a], [b]) => b - a)) {
    source = source.slice(0, start) + JSON.stringify(path) + source.slice(end);
  }
  return source;
}

export async function linkImports<T extends LinkedUnit>(
  callerPath: string,
  source: string,
  bindings: Binding[],
  consumer: SpecDocument,
  directory: string,
  root: string,
  declared: Awaited<ReturnType<typeof declaredImports>>,
  load: Load<T>,
  loadForeign?: (dependency: VerifiedForeign) => Promise<T[]>,
): Promise<LinkedModule<T>> {
  const imports = new Map<string, ImportLink<T>>();
  const bound = new Set<string>();
  const refinements: LinkedModule<T>["refinements"] = [];
  const edits = new Map<number, { end: number; path: string }>();
  const used = new Set<string>();
  const resolved = new Map<
    string,
    { units: T[]; boundary?: SpecDocument }
  >();

  async function localTarget(
    path: string,
  ): Promise<{ units: T[]; boundary?: SpecDocument }> {
    const named = await readImport(path);
    if (named.kind !== "Interface") return { units: await load(path, named) };
    bound.add(named.title);
    if (await resolveNamedSpec(callerPath, named.title) !== path) {
      throw new VerificationError(
        "dependencies",
        `Interface ${named.title} does not match the composition scope.`,
      );
    }
    await assertInterface(path, named);
    const implementation = await bindInterface(callerPath, named, consumer);
    const units = await load(implementation.path, implementation.document);
    for (const spec of implementation.overlays) {
      const unit = importedFunction(units, spec.signature.name, path);
      refinements.push({ unit, spec });
    }
    return { units, boundary: named };
  }

  for (const binding of bindings) {
    const path = resolveWorkspacePath(
      directory,
      binding.source + ".v.md",
      root,
    );
    const entry = declared.paths.get(path);
    let target = resolved.get(path);
    if (!target) {
      if (binding.source.endsWith(".wasm")) {
        const foreign = declared.foreign.get(path);
        if (!foreign || !loadForeign) {
          throw new VerificationError(
            "dependencies",
            `Foreign ABI import requires a verified declaration for ${binding.source}.`,
          );
        }
        target = { units: await loadForeign(foreign) };
      } else target = await localTarget(path);
      resolved.set(path, target);
    }
    const unit = importedFunction(target.units, binding.imported, path);
    const boundary = target.boundary?.functions.find(({ signature }) =>
      signature.name === binding.imported
    );
    if (target.boundary && !boundary) {
      throw new VerificationError(
        "dependencies",
        `Name ${binding.imported} is absent from interface ${target.boundary.title}.`,
      );
    }
    checkPermissionCeilings(unit, consumer, entry?.allow);
    imports.set(binding.local, {
      unit,
      boundary,
      permissions: unit.spec.permissions,
    });
    used.add(path);
    stageEdit(source, binding, unit, edits);
  }
  const unused = [...declared.paths].find(([path]) => !used.has(path));
  if (unused) {
    throw new VerificationError(
      "dependencies",
      `No implementation import matches ${unused[1].path}.`,
      unused[1].line,
    );
  }
  return { source: rewriteSource(source, edits), imports, refinements, bound };
}

export async function checkBindings<T extends LinkedUnit>(
  path: string,
  consumer: SpecDocument,
  linked: LinkedModule<T>,
  checked: Set<string>,
  load: Load<T>,
  selfIdentity?: string,
): Promise<
  { refinements: LinkedModule<T>["refinements"]; selfOverlays: Spec[] }
> {
  const refinements = [...linked.refinements];
  const selfOverlays: Spec[] = [];
  for (const title of consumer.bindings.keys()) {
    if (linked.bound.has(title)) continue;
    const interfacePath = await resolveNamedSpec(path, title);
    const abstract = await resolveInterface(path, title);
    const implementation = await bindInterface(path, abstract, consumer);
    const identity = JSON.stringify([interfacePath, implementation.path]);
    if (checked.has(identity)) continue;
    checked.add(identity);
    if (selfIdentity && implementation.path === selfIdentity) {
      selfOverlays.push(...implementation.overlays);
      continue;
    }
    const units = await load(implementation.path, implementation.document);
    for (const spec of implementation.overlays) {
      refinements.push({
        unit: importedFunction(units, spec.signature.name, implementation.path),
        spec,
      });
    }
  }
  return { refinements, selfOverlays };
}

export function attachSelfOverlays<T extends LinkedUnit>(
  units: T[],
  overlays: readonly Spec[],
  path: string,
): LinkedModule<T>["refinements"] {
  return overlays.map((spec) => ({
    unit: importedFunction(units, spec.signature.name, path),
    spec,
  }));
}

function importedFunction<T extends LinkedUnit>(
  units: T[],
  name: string,
  path: string,
): T {
  const unit = units.find(({ fn }) => fn.signature.name === name);
  if (!unit) {
    throw new VerificationError(
      "dependencies",
      `Imported name ${name} is absent from ${path}.`,
    );
  }
  return unit;
}

function stageEdit(
  source: string,
  binding: Binding,
  unit: LinkedUnit,
  edits: Map<number, { end: number; path: string }>,
): void {
  const token = source.slice(binding.start, binding.end);
  if (token !== `"${binding.source}"` && token !== `'${binding.source}'`) {
    throw new VerificationError(
      "dependencies",
      "Expected an unescaped relative import path.",
    );
  }
  edits.set(binding.start, {
    end: binding.end,
    path: `../${unit.runnerModule}`,
  });
}
