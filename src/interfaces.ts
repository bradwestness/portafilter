import { validateIntegerInterface } from "./integer/proof.ts";
import { enforceBudgetCeiling, enforceOverflowCeiling } from "./limits.ts";
import { signatureKey } from "./domain.ts";
import {
  type Condition,
  type Spec,
  type SpecDocument,
  VerificationError,
} from "./model.ts";
import {
  ancestorDirectories,
  fileInfo,
  modulePaths,
  regularPath,
  withinWorkspace,
  workspaceRoot,
} from "./workspace.ts";
import { readSpec } from "./workspace-spec.ts";

export async function assertInterface(
  path: string,
  document: SpecDocument,
): Promise<void> {
  try {
    await validateShape(path, document);
  } catch (error) {
    throw error instanceof VerificationError ? error.inSpec(path) : error;
  }
}

async function validateShape(
  path: string,
  document: SpecDocument,
): Promise<void> {
  const { artifact } = modulePaths(path);
  if (await fileInfo(artifact)) {
    throw new VerificationError(
      "check",
      "An Interface cannot have an implementation artifact.",
    );
  }
  for (const spec of document.functions) {
    if (spec.integers) {
      validateIntegerInterface(spec);
      continue;
    }
    const { signature, given, contracts } = spec;
    const primitives = ["boolean", "number", "string"];
    const types = new Map(
      signature.parameters.map(({ name, type }) => [name, type]),
    );
    if (
      [...types.values()].some((type) => !primitives.includes(type)) ||
      ![...primitives, "void"].includes(signature.returns)
    ) {
      throw new VerificationError(
        "check",
        "Interfaces currently require portable scalar signatures.",
      );
    }
    types.set("result", signature.returns);
    for (
      const condition of [
        ...given,
        ...contracts.flatMap(({ when, ensures }) =>
          when ? [when, ensures] : [ensures]
        ),
      ]
    ) validateInterfaceCondition(condition, types);
  }
}

function validateInterfaceCondition(
  condition: Condition,
  types: ReadonlyMap<string, string>,
): void {
  switch (condition.kind) {
    case "constant":
      return;
    case "not":
      return validateInterfaceCondition(condition.operand, types);
    case "and":
    case "or":
      validateInterfaceCondition(condition.left, types);
      validateInterfaceCondition(condition.right, types);
      return;
    case "compareRef":
      throw new VerificationError(
        "check",
        "Interface contract uses an invalid scalar operand.",
      );
  }
  const ref = condition.reference;
  const type = types.get(ref.kind === "input" ? ref.name : "result");
  if (
    ref.kind === "result" && ref.field !== undefined ||
    (condition.kind === "string"
      ? type !== "string"
      : typeof condition.value !== type) ||
    condition.kind === "compare" &&
      !["eq", "ne"].includes(condition.operator) && type !== "number"
  ) {
    throw new VerificationError(
      "check",
      "Interface contract uses an invalid scalar operand.",
    );
  }
}

export async function resolveNamedSpec(
  path: string,
  title: string,
): Promise<string> {
  const parent = modulePaths(path).parent || ".";
  const root = await workspaceRoot(parent);
  const directories = await ancestorDirectories(parent);
  for (const directory of directories) {
    if (!withinWorkspace(directory, root)) break;
    const candidates = await Promise.all(["ts", "js"].map(async (extension) => {
      const file = `${directory}/${title}.${extension}.v.md`;
      if (!await fileInfo(file)) return undefined;
      if (!await regularPath(file)) {
        throw new VerificationError(
          "dependencies",
          `${title} must resolve to a regular workspace file.`,
        );
      }
      return file;
    }));
    const matches = candidates.filter((file) => file !== undefined);
    if (matches.length > 1) {
      throw new VerificationError(
        "dependencies",
        `Ambiguous specification ${title}.`,
      );
    }
    const file = matches[0];
    if (file) return file;
  }
  throw new VerificationError(
    "dependencies",
    `Specification ${title} was not found in the workspace.`,
  );
}

export async function resolveInterface(
  path: string,
  title: string,
): Promise<SpecDocument> {
  const file = await resolveNamedSpec(path, title);
  const document = await readSpec(file).catch((error: unknown) => {
    throw error instanceof VerificationError ? error.inSpec(file) : error;
  });
  if (document.kind !== "Interface" || document.title !== title) {
    throw new VerificationError(
      "dependencies",
      `Expected an Interface named ${title}.`,
    );
  }
  await assertInterface(file, document);
  return document;
}

export function interfaceOverlay(
  actual: SpecDocument,
  abstract: SpecDocument,
): Spec[] {
  const title = abstract.title;
  return abstract.functions.map((required) => {
    const name = required.signature.name;
    const implementation = actual.functions.find((fn) =>
      fn.signature.name === name
    );
    if (
      !implementation ||
      signatureKey(implementation.signature) !==
        signatureKey(required.signature) ||
      implementation.signature.parameters.some((param, index) =>
        Boolean(param.mutable) !==
          Boolean(required.signature.parameters[index]?.mutable)
      )
    ) {
      throw new VerificationError(
        "export",
        `Interface ${title} requires an exact signature for ${name}.`,
      );
    }
    if (
      implementation.permissions.some((capability) =>
        !required.permissions.includes(capability)
      )
    ) {
      throw new VerificationError(
        "dependencies",
        `Implementation widens the permissions of interface ${title}.`,
      );
    }
    enforceOverflowCeiling(
      implementation.overflow,
      required.overflow,
      "dependencies",
    );
    enforceBudgetCeiling(
      implementation.budget,
      required.budget,
      "dependencies",
    );
    if (required.integers && implementation.integers) {
      return {
        ...required,
        permissions: implementation.permissions,
        integers: {
          ...required.integers,
          ensures: [
            ...implementation.integers.requires,
            ...required.integers.ensures,
          ],
        },
      };
    }
    if (required.integers || implementation.integers) {
      throw new VerificationError(
        "dependencies",
        "Interface and implementation require the same proof model.",
      );
    }
    return {
      ...required,
      contracts: [
        ...implementation.given.map((ensures) => ({ line: 1, ensures })),
        ...required.contracts,
      ],
    };
  });
}

export async function resolveImplementedInterfaces(
  path: string,
  concrete: SpecDocument,
): Promise<SpecDocument[]> {
  const result: SpecDocument[] = [];
  for (const title of new Set(concrete.implements)) {
    result.push(await resolveInterface(path, title));
  }
  return result;
}

export function overlayInterfaces(
  concrete: SpecDocument,
  interfaces: readonly SpecDocument[],
): Map<string, Spec[]> {
  const result = new Map<string, Spec[]>();
  for (const abstract of interfaces) {
    for (const overlay of interfaceOverlay(concrete, abstract)) {
      const name = overlay.signature.name;
      const entries = result.get(name) ?? [];
      entries.push(overlay);
      result.set(name, entries);
    }
  }
  return result;
}

export async function refinementContracts(
  path: string,
  concrete: SpecDocument,
): Promise<Map<string, Spec[]>> {
  return overlayInterfaces(
    concrete,
    await resolveImplementedInterfaces(path, concrete),
  );
}
