import { checkTopology } from "./topology.ts";
import { modulePaths } from "./workspace.ts";
import { loadImplementation } from "./compiler.ts";
import { domain, signatureKey } from "./domain.ts";
import {
  type Implementation,
  type Module,
  type Returned,
  type Spec,
  VerificationError,
} from "./model.ts";
import { readSpec } from "./workspace-spec.ts";

export interface Unit {
  path: string;
  basename: string;
  snapshot: string;
  spec: Spec;
  module: Module;
  dependencies: Map<string, Unit>;
}

export interface FunctionNode {
  unit: Unit;
  fn: Implementation;
}

function outputs(fn: Implementation): Returned[] {
  return [...fn.cases.map(({ value }) => value), fn.otherwise];
}

export function resolveCall(node: FunctionNode, name: string): FunctionNode {
  const imported = node.unit.dependencies.get(name);
  if (imported) return { unit: imported, fn: imported.module.exported };
  const fn = [node.unit.module.exported, ...node.unit.module.helpers].find((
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

  for (const fn of [unit.module.exported, ...unit.module.helpers]) {
    visit({ unit, fn });
  }
}

function validateImported(caller: Unit, callee: Unit, imported: string): void {
  if (callee.module.exported.signature.name !== imported) {
    throw new VerificationError(
      "dependencies",
      `Imported name ${imported} does not match ${callee.path}.`,
    );
  }
  for (const capability of callee.spec.permissions) {
    if (!caller.spec.permissions.includes(capability)) {
      throw new VerificationError(
        "dependencies",
        `Import ${callee.path} widens permissions with ${capability}.`,
      );
    }
  }
}

async function regularFile(path: string): Promise<string> {
  try {
    if ((await Deno.lstat(path)).isFile) return await Deno.readTextFile(path);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
  throw new VerificationError(
    "dependencies",
    `Expected a regular paired file at ${path}.`,
  );
}

export async function loadGraph(
  path: string,
  temp: string,
  root: Spec,
  override?: string,
): Promise<Unit[]> {
  const loaded = new Map<string, Unit>();
  const visiting = new Set<string>();
  const ordered: Unit[] = [];
  await Deno.mkdir(`${temp}/modules`);

  async function load(path: string, spec?: Spec): Promise<Unit> {
    const { artifact, parent, basename } = modulePaths(path);
    const key = await Deno.realPath(parent || ".");
    const identity = JSON.stringify([key, basename]);
    if (visiting.has(identity)) {
      throw new VerificationError("dependencies", `Cyclic import at ${path}.`);
    }
    const previous = loaded.get(identity);
    if (previous) return previous;
    visiting.add(identity);

    if (!spec && !(await Deno.lstat(path)).isFile) {
      throw new VerificationError(
        "dependencies",
        `Expected a regular paired file at ${path}.`,
      );
    }
    const paired = spec ?? await readSpec(path);
    if (!spec && paired.expectFailure) {
      throw new VerificationError(
        "dependencies",
        "A negative verification specimen cannot be imported.",
      );
    }
    if (paired.scenarios.length || paired.simulations.length) {
      throw new VerificationError(
        "dependencies",
        "Effect modules cannot be imported into a proof graph.",
      );
    }
    if (paired.permissions.some((capability) => capability !== "alloc")) {
      throw new VerificationError(
        "capabilities",
        "Pure proof modules support only pure or alloc.",
      );
    }
    const snapshot = `${temp}/modules/${basename}`;
    const source = spec && override !== undefined
      ? override
      : await regularFile(artifact);
    await Deno.writeTextFile(
      snapshot,
      basename.endsWith(".js") ? "// @ts-check\n" + source : source,
    );
    const module = await loadImplementation(temp, snapshot);
    if (
      signatureKey(paired.signature) !== signatureKey(module.exported.signature)
    ) {
      throw new VerificationError(
        "check",
        `The spec signature must match the named export in ${artifact}.`,
      );
    }
    const unit: Unit = {
      path,
      basename,
      snapshot,
      spec: paired,
      module,
      dependencies: new Map(),
    };
    for (const binding of module.imports) {
      const callee = await load(`${parent}${binding.source.slice(2)}.v.md`);
      validateImported(unit, callee, binding.imported);
      unit.dependencies.set(binding.local, callee);
    }
    if (paired.topology) checkTopology(unit, paired.topology);
    validateCalls(unit);
    visiting.delete(identity);
    loaded.set(identity, unit);
    ordered.push(unit);
    return unit;
  }

  await load(path, root);
  return ordered;
}
