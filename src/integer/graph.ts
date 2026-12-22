import { loadWasm } from "./wasm.ts";
import { loadIntegerImplementation } from "../compiler.ts";
import { signatureKey } from "../domain.ts";
import { checkSnapshot } from "../examples.ts";
import {
  attachSelfOverlays,
  checkBindings,
  declaredImports,
  type ImportLink,
  type LinkedModule,
  linkImports,
} from "../imports.ts";
import {
  overlayInterfaces,
  resolveImplementedInterfaces,
} from "../interfaces.ts";
import { type Spec, type SpecDocument, VerificationError } from "../model.ts";
import { checkSequenceBindings } from "../sequence-parse.ts";
import { checkTopology, type TopologyUnit } from "../topology.ts";
import {
  modulePaths,
  regularPath,
  withinWorkspace,
  workspaceRoot,
} from "../workspace.ts";
import { readSpec } from "../workspace-spec.ts";
import type {
  Expression,
  MutableRecordFields,
  RecordShapes,
} from "./expression.ts";
import type { IntegerFunction } from "./lower.ts";
import { type Invariants, invariants } from "./records.ts";

export interface IntegerUnit {
  attestedDependencies?: TopologyUnit["dependencies"];
  path: string;
  identity: string;
  basename: string;
  runnerModule: string;
  document: SpecDocument;
  spec: Spec;
  fn: IntegerFunction;
  records: RecordShapes;
  mutableRecords: MutableRecordFields;
  constraints: Invariants;
  locals: Map<string, IntegerUnit>;
  dependencies: Map<string, ImportLink<IntegerUnit>>;
  overlays: Spec[];
  bindingProofs: LinkedModule<IntegerUnit>["refinements"];
  attested?: true;
}

export function findCall(
  unit: IntegerUnit,
  name: string,
): ImportLink<IntegerUnit> {
  const local = unit.locals.get(name);
  const imported = unit.dependencies.get(name);
  if (imported) return imported;
  if (local) return { unit: local, permissions: local.spec.permissions };
  throw new VerificationError(
    "dependencies",
    `Unknown portable call ${name}.`,
    undefined,
    undefined,
    unit.path,
  );
}

function validateDocument(document: SpecDocument, dependency: boolean): void {
  const first = document.functions[0];
  if (
    document.kind !== "Behavior" || !first?.integers ||
    dependency && first.expectFailure
  ) {
    throw new VerificationError(
      "dependencies",
      "Portable calls require paired Behavior modules with the same proof model.",
    );
  }
  if (document.functions.some((fn) => fn.machine)) {
    throw new VerificationError(
      "parse",
      "Portable integer and byte modules cannot yet execute machine blocks.",
    );
  }
}

function checkIntegerCapabilities(document: SpecDocument): void {
  for (const fn of document.functions) {
    for (const sim of fn.integers?.simulations ?? []) {
      for (const fixture of sim.fixtures) {
        const required = fixture.kind === "store" ? fixture.capability : "http";
        if (!fn.permissions.includes(required)) {
          throw new VerificationError(
            "capabilities",
            `Virtual host use requires the ${required} capability.`,
          );
        }
      }
    }
    for (const scenario of fn.integers?.scenarios ?? []) {
      if (scenario.usesIo && !fn.permissions.includes("io")) {
        throw new VerificationError(
          "capabilities",
          "Scenario stdio clauses require the io capability.",
          scenario.line,
        );
      }
    }
  }
}

function checkRecordMutability(
  spec: Spec,
  records: RecordShapes,
  mutableRecords: MutableRecordFields,
): void {
  const seenMutTypes = new Set<string>();
  const allRecordParams = spec.signature.parameters.filter(({ type }) =>
    Object.hasOwn(records, type)
  );
  for (const param of spec.signature.parameters) {
    const isRecord = Object.hasOwn(records, param.type);
    const hasMutable = (mutableRecords[param.type]?.length ?? 0) > 0;
    if (param.mutable) {
      if (!isRecord || !hasMutable) {
        throw new VerificationError(
          "check",
          `Mutable parameter ${param.name} requires a record type with non-readonly fields.`,
        );
      }
      if (
        seenMutTypes.has(param.type) ||
        allRecordParams.filter(({ type }) => type === param.type).length > 1
      ) {
        throw new VerificationError(
          "check",
          `Multiple parameters of mutable record type ${param.type} could alias.`,
        );
      }
      seenMutTypes.add(param.type);
    } else if (isRecord && hasMutable) {
      throw new VerificationError(
        "check",
        `Record parameter ${param.name} has mutable fields; declare mut ${param.type} or mark all fields readonly.`,
      );
    }
  }
}

function exportsMatch(
  document: SpecDocument,
  functions: IntegerFunction[],
  records: RecordShapes,
  mutableRecords: MutableRecordFields,
): { spec: Spec; fn: IntegerFunction }[] {
  const byName = new Map(functions.map((fn) => [fn.signature.name, fn]));
  if (byName.size !== document.functions.length) {
    throw new VerificationError(
      "export",
      "Behavior must declare every exported integer function.",
    );
  }
  return document.functions.map((spec) => {
    const fn = byName.get(spec.signature.name);
    if (!fn || signatureKey(fn.signature) !== signatureKey(spec.signature)) {
      throw new VerificationError(
        "export",
        `The integer signature for ${spec.signature.name} must match its named export.`,
      );
    }
    checkRecordMutability(spec, records, mutableRecords);
    return { spec, fn };
  });
}

function calls(expression: Expression): string[] {
  switch (expression.kind) {
    case "call":
      return [expression.name, ...expression.args.flatMap(calls)];
    case "binary":
      return [...calls(expression.left), ...calls(expression.right)];
    case "if":
      return [
        ...calls(expression.condition),
        ...calls(expression.yes),
        ...calls(expression.no),
      ];
    case "load":
      return [...calls(expression.operand), ...calls(expression.index)];
    case "length":
    case "unary":
    case "wrap":
      return calls(expression.operand);
    case "forall":
    case "exists":
    case "count":
      return [
        ...calls(expression.low),
        ...calls(expression.high),
        ...calls(expression.body),
      ];
    case "permutation":
      return [...calls(expression.left), ...calls(expression.right)];
    case "record":
      return expression.fields.flatMap(({ value }) => calls(value));
    default:
      return [];
  }
}

function validateCalls(units: IntegerUnit[]): void {
  const active = new Set<IntegerUnit>();
  const done = new Set<IntegerUnit>();
  function visit(unit: IntegerUnit): void {
    if (done.has(unit)) return;
    if (active.has(unit)) {
      throw new VerificationError(
        "dependencies",
        `Recursive portable call to ${unit.fn.signature.name}.`,
        undefined,
        undefined,
        unit.path,
      );
    }
    active.add(unit);
    for (const name of calls(unit.fn.body)) visit(findCall(unit, name).unit);
    for (const mutation of Object.values(unit.fn.mutations ?? {})) {
      for (const name of calls(mutation)) visit(findCall(unit, name).unit);
    }
    active.delete(unit);
    done.add(unit);
  }
  for (const unit of units) visit(unit);
}

export async function loadIntegerGraph(
  temp: string,
  rootPath: string,
  root: SpecDocument,
  reports?: ReadonlyMap<string, unknown>,
): Promise<IntegerUnit[]> {
  const workspace = await workspaceRoot(modulePaths(rootPath).parent || ".");
  const ordered: IntegerUnit[] = [];
  const loaded = new Map<string, IntegerUnit[]>();
  const visiting = new Set<string>();
  const bindingChecks = new Set<string>();
  let index = 0;
  await Deno.mkdir(`${temp}/modules`);

  async function load(
    path: string,
    document?: SpecDocument,
  ): Promise<IntegerUnit[]> {
    try {
      return await loadModule(path, document);
    } catch (error) {
      throw error instanceof VerificationError ? error.inSpec(path) : error;
    }
  }

  async function loadModule(
    path: string,
    document?: SpecDocument,
  ): Promise<IntegerUnit[]> {
    const { parent, basename } = modulePaths(path);
    const directory = await Deno.realPath(parent || ".");
    const artifact = `${directory}/${basename}`;
    const identity = artifact + ".v.md";
    if (visiting.has(identity)) {
      throw new VerificationError("dependencies", `Cyclic import at ${path}.`);
    }
    const prior = loaded.get(identity);
    if (prior) return prior;
    visiting.add(identity);

    const paired = document ?? await readSpec(path);
    validateDocument(paired, path !== rootPath);
    const nested = await workspaceRoot(directory);
    const boundary = withinWorkspace(nested, workspace) ? nested : workspace;
    const imports = await declaredImports(paired, directory, boundary, reports);
    const folder = String(index++);
    const runnerModule = `${folder}/${basename}`;
    const snapshot = `${temp}/modules/${runnerModule}`;
    if (!await regularPath(artifact)) {
      throw new VerificationError(
        "dependencies",
        "Missing regular paired implementation.",
      );
    }
    await Deno.mkdir(`${temp}/modules/${folder}`);
    const source = await Deno.readTextFile(artifact);
    await Deno.writeTextFile(snapshot, source);
    const compiled = await loadIntegerImplementation(temp, snapshot);
    const linked = await linkImports(
      path,
      source,
      compiled.imports,
      paired,
      directory,
      boundary,
      imports,
      load,
      (dependency) => loadWasm(dependency, temp, String(index++)),
    );
    if (compiled.imports.length) {
      await Deno.writeTextFile(snapshot, linked.source);
    }
    const firstSpec = paired.functions[0];
    if (firstSpec?.topology) {
      checkTopology(
        {
          path,
          basename,
          dependencies: linked.imports,
          attestedDependencies: imports.attestedDependencies,
        },
        firstSpec.topology,
      );
    }
    checkSequenceBindings(paired.integerSequences ?? [], {
      path,
      document: paired,
      dependencies: linked.imports,
    });
    const bound = await checkBindings(
      path,
      paired,
      linked,
      bindingChecks,
      load,
      identity,
    );
    const implemented = await resolveImplementedInterfaces(path, paired);
    await checkSnapshot(temp, snapshot);
    const constraints = invariants(paired, compiled.records);
    checkIntegerCapabilities(paired);
    const overlays = overlayInterfaces(paired, implemented);
    const locals = new Map<string, IntegerUnit>();
    const mutableRecords = compiled.mutableRecords ?? {};
    const units: IntegerUnit[] = exportsMatch(
      paired,
      compiled.functions,
      compiled.records,
      mutableRecords,
    ).map((
      { spec, fn },
    ) => ({
      path,
      identity,
      basename,
      runnerModule,
      document: paired,
      spec,
      fn,
      records: compiled.records,
      mutableRecords,
      constraints,
      locals,
      dependencies: linked.imports,
      attestedDependencies: imports.attestedDependencies,
      overlays: overlays.get(fn.signature.name) ?? [],
      bindingProofs: [],
    }));
    for (const unit of units) locals.set(unit.fn.signature.name, unit);
    const first = units[0];
    if (first) {
      first.bindingProofs = [
        ...bound.refinements,
        ...attachSelfOverlays(units, bound.selfOverlays, identity),
      ];
    }
    visiting.delete(identity);
    loaded.set(identity, units);
    ordered.push(...units);
    return units;
  }

  await load(rootPath, root);
  validateCalls(ordered);
  return ordered;
}
