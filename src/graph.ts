import { checkSequenceBindings } from "./sequence-parse.ts";
import { checkTopology } from "./topology.ts";
import {
  modulePaths,
  regularPath,
  withinWorkspace,
  workspaceRoot,
} from "./workspace.ts";
import { loadImplementation } from "./compiler.ts";
import { checkSnapshot } from "./examples.ts";
import { domain, signatureKey } from "./domain.ts";
import {
  type Implementation,
  type Module,
  type Returned,
  type Spec,
  type SpecDocument,
  VerificationError,
} from "./model.ts";
import { readSpec } from "./workspace-spec.ts";
import {
  overlayInterfaces,
  resolveImplementedInterfaces,
} from "./interfaces.ts";
import {
  attachSelfOverlays,
  checkBindings,
  declaredImports,
  type ImportLink,
  type LinkedModule,
  linkImports,
} from "./imports.ts";

export interface Unit {
  path: string;
  identity: string;
  basename: string;
  runnerModule: string;
  spec: Spec;
  module: Module;
  fn: Implementation;
  document: SpecDocument;
  refinements: Spec[];
  dependencies: Map<string, ImportLink>;
  bindingProofs: LinkedModule["refinements"];
}

export interface FunctionNode {
  unit: Unit;
  fn: Implementation;
  boundary?: Spec;
}

function outputs(fn: Implementation): Returned[] {
  return [...fn.cases.map(({ value }) => value), fn.otherwise];
}

export function resolveCall(node: FunctionNode, name: string): FunctionNode {
  const imported = node.unit.dependencies.get(name);
  if (imported) {
    return {
      unit: imported.unit,
      fn: imported.unit.fn,
      boundary: imported.boundary,
    };
  }
  const fn = [...node.unit.module.exports, ...node.unit.module.helpers].find((
    { signature },
  ) => signature.name === name);
  if (!fn) {
    throw new VerificationError(
      "capabilities",
      `Call to unbound function ${name}.`,
    );
  }
  return { unit: node.unit, fn };
}

function validateCalls(unit: Unit): void {
  const visiting = new Set<Implementation>();
  const checked = new Set<Implementation>();

  function visit(node: FunctionNode): void {
    if (checked.has(node.fn)) return;
    if (visiting.has(node.fn)) {
      throw new VerificationError(
        "dependencies",
        "Recursive calls are unsupported.",
      );
    }
    visiting.add(node.fn);
    for (const parameter of node.fn.signature.parameters) {
      domain(parameter.type, node.unit.module.aliases);
    }
    for (const value of outputs(node.fn)) {
      if (
        value.kind === "record" && !node.unit.spec.permissions.includes("alloc")
      ) {
        throw new VerificationError(
          "capabilities",
          "Constructing a record requires the alloc capability.",
        );
      }
      if (value.kind !== "call") continue;
      const callee = resolveCall(node, value.name);
      if (value.args.length !== callee.fn.signature.parameters.length) {
        throw new VerificationError(
          "check",
          `Argument count does not match ${value.name}.`,
        );
      }
      visit(callee);
    }
    visiting.delete(node.fn);
    checked.add(node.fn);
  }

  for (const fn of [...unit.module.exports, ...unit.module.helpers]) {
    visit({ unit, fn });
  }
}

function matchExports(
  document: SpecDocument,
  module: Module,
  artifact: string,
) {
  const exports = new Map(module.exports.map((fn) => [fn.signature.name, fn]));
  if (exports.size !== document.functions.length) {
    throw new VerificationError(
      "export",
      `Behavior must declare every exported function in ${artifact}.`,
    );
  }
  return document.functions.map((spec) => {
    const fn = exports.get(spec.signature.name);
    if (!fn || signatureKey(spec.signature) !== signatureKey(fn.signature)) {
      throw new VerificationError(
        "export",
        `The spec signature for ${spec.signature.name} must match the named export in ${artifact}.`,
      );
    }
    return { spec, fn };
  });
}

async function readArtifact(
  directory: string,
  basename: string,
): Promise<string> {
  const path = `${directory}/${basename}`;
  if (!await regularPath(path)) {
    throw new VerificationError(
      "dependencies",
      `Expected a regular paired file at ${path}.`,
    );
  }
  return await Deno.readTextFile(path);
}

function validateDocument(document: SpecDocument, imported: boolean): Spec {
  const first = document.functions[0];
  if (!first) {
    throw new VerificationError("parse", "Expected a function signature.");
  }
  if (first.integers) {
    throw new VerificationError(
      "dependencies",
      "Integer functions cannot be linked in a scalar proof graph.",
    );
  }
  if (document.kind === "Interface") {
    throw new VerificationError(
      "dependencies",
      `Unbound interface ${document.title}.`,
    );
  }
  if (imported && (first.expectFailure || document.kind === "Tests")) {
    throw new VerificationError(
      "dependencies",
      "A verification test specimen cannot be imported.",
    );
  }
  if (
    document.functions.some((spec) =>
      spec.scenarios.length || spec.simulations.length
    )
  ) {
    throw new VerificationError(
      "dependencies",
      "Effect modules cannot be imported into a proof graph.",
    );
  }
  return first;
}

export async function loadGraph(
  rootPath: string,
  temp: string,
  root: SpecDocument,
  override?: string,
  reports?: ReadonlyMap<string, unknown>,
): Promise<Unit[]> {
  const loaded = new Map<string, Unit[]>();
  const visiting = new Set<string>();
  const bindingChecks = new Set<string>();
  const ordered: Unit[] = [];
  const workspace = await workspaceRoot(modulePaths(rootPath).parent || ".");
  let modules = 0;
  await Deno.mkdir(`${temp}/modules`);

  async function load(path: string, document?: SpecDocument): Promise<Unit[]> {
    try {
      return await loadModule(path, document);
    } catch (error) {
      throw error instanceof VerificationError ? error.inSpec(path) : error;
    }
  }

  async function loadModule(
    path: string,
    document?: SpecDocument,
  ): Promise<Unit[]> {
    const { artifact, parent, basename } = modulePaths(path);
    const directory = await Deno.realPath(parent || ".");
    const identity = `${directory}/${basename}`;
    if (visiting.has(identity)) {
      throw new VerificationError("dependencies", `Cyclic import at ${path}.`);
    }
    const previous = loaded.get(identity);
    if (previous) return previous;
    visiting.add(identity);

    const paired = document ?? await readSpec(path);
    const first = validateDocument(paired, path !== rootPath);
    const nested = await workspaceRoot(directory);
    const boundary = withinWorkspace(nested, workspace) ? nested : workspace;
    const imports = await declaredImports(paired, directory, boundary, reports);
    const folder = String(modules++);
    const runnerModule = `${folder}/${basename}`;
    const snapshot = `${temp}/modules/${runnerModule}`;
    await Deno.mkdir(`${temp}/modules/${folder}`);
    const source = path === rootPath && override !== undefined
      ? override
      : await readArtifact(directory, basename);
    await Deno.writeTextFile(snapshot, source);
    const module = await loadImplementation(temp, snapshot);
    const linked = await linkImports(
      path,
      source,
      module.imports,
      paired,
      directory,
      boundary,
      imports,
      load,
    );
    if (module.imports.length) {
      await Deno.writeTextFile(snapshot, linked.source);
    }
    if (first.topology) {
      checkTopology(
        {
          path,
          basename,
          dependencies: linked.imports,
          attestedDependencies: imports.attestedDependencies,
        },
        first.topology,
      );
    }
    checkSequenceBindings(paired.sequences, {
      path,
      document: paired,
      dependencies: linked.imports,
    });
    const selfSpec = identity + ".v.md";
    const bound = await checkBindings(
      path,
      paired,
      linked,
      bindingChecks,
      load,
      selfSpec,
    );
    const implemented = await resolveImplementedInterfaces(path, paired);
    await checkSnapshot(temp, snapshot);
    if (first.permissions.some((capability) => capability !== "alloc")) {
      throw new VerificationError(
        "capabilities",
        "Pure proof modules support only pure or alloc.",
      );
    }
    const probe: Unit = {
      path,
      identity: selfSpec,
      basename,
      runnerModule,
      spec: first,
      fn: module.exports[0] ??
        { signature: first.signature, cases: [], otherwise: { kind: "unit" } },
      module,
      dependencies: linked.imports,
      bindingProofs: [],
      document: paired,
      refinements: [],
    };
    validateCalls(probe);
    const units = matchExports(paired, module, artifact).map((
      { spec, fn },
    ) => ({
      path,
      identity: selfSpec,
      basename,
      runnerModule,
      spec,
      fn,
      module,
      dependencies: linked.imports,
      attestedDependencies: imports.attestedDependencies,
      bindingProofs: [] as LinkedModule["refinements"],
      document: paired,
      refinements: [] as Spec[],
    }));
    const unit = units[0];
    if (!unit) {
      throw new VerificationError("export", "Expected a function export.");
    }
    unit.bindingProofs = [
      ...bound.refinements,
      ...attachSelfOverlays(units, bound.selfOverlays, selfSpec),
    ];
    const refinements = overlayInterfaces(paired, implemented);
    for (const item of units) {
      item.refinements = refinements.get(item.fn.signature.name) ?? [];
    }
    visiting.delete(identity);
    loaded.set(identity, units);
    ordered.push(...units);
    return units;
  }

  await load(rootPath, root);
  return ordered;
}
