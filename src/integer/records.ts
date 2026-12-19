import { type Spec, type SpecDocument, VerificationError } from "../model.ts";
import { arrayElement } from "./arrays.ts";
import {
  type Expression,
  integerWidth,
  optionType,
  type RecordShapes,
} from "./expression.ts";
import { parseInvariant } from "./parse.ts";
import { Encoder, sort, type Term } from "./smt.ts";

export interface Invariant {
  line: number;
  expression: Expression;
}
export type Invariants = ReadonlyMap<string, Invariant[]>;

export function fields(
  type: string,
  records: RecordShapes,
): Record<string, string> | undefined {
  return Object.hasOwn(records, type) ? records[type] : undefined;
}

export function layout(
  name: string,
  type: string,
  records: RecordShapes,
): [string, string][] {
  if (
    type === "boolean" || type === "bytes" || type === "void" ||
    integerWidth(type) || arrayElement(type)
  ) {
    return [[name, type]];
  }
  const record = fields(optionType(type) ?? type, records);
  if (!record) {
    throw new VerificationError(
      "check",
      `Unknown portable record type ${type}.`,
    );
  }
  return Object.entries(record).map((
    [field, type],
  ) => [name + "." + field, type]);
}

export function invariants(
  document: SpecDocument,
  records: RecordShapes,
): Invariants {
  const result = new Map<string, Invariant[]>();
  for (const declaration of document.invariants ?? []) {
    const record = fields(declaration.type, records);
    if (!record || !Object.keys(record).length) {
      throw new VerificationError(
        "check",
        `Unknown or empty invariant type ${declaration.type}.`,
        declaration.line,
      );
    }
    const expression = parseInvariant(
      declaration,
      Object.keys(record),
      document.integerConstants ?? [],
    );
    const widths = new Set(
      Object.values(record).flatMap((type) => integerWidth(type) ?? []),
    );
    const width = widths.size ? Math.max(...widths) : 64;
    const terms = new Map(
      Object.entries(record).map(([name, type], index): [string, Term] => [
        name,
        {
          sort: type === "boolean" ? "Bool" : "Int",
          code: `field${index}`,
          width: integerWidth(type),
        },
      ]),
    );
    try {
      sort(
        new Encoder(
          document.functions[0]?.overflow ?? "unbounded",
          width,
          false,
          undefined,
          undefined,
          widths.size ? widths : new Set([64]),
        ).encode(expression, terms, "true"),
        "Bool",
      );
    } catch (error) {
      if (!(error instanceof VerificationError)) {
        throw error;
      }
      throw new VerificationError("check", error.message, declaration.line);
    }
    const entries = result.get(declaration.type) ?? [];
    entries.push({ expression, line: declaration.line });
    result.set(declaration.type, entries);
  }
  return result;
}

export function fieldTerms(
  parameter: string,
  terms: ReadonlyMap<string, Term>,
): Map<string, Term> {
  const prefix = parameter + ".";
  return new Map(
    [...terms].filter(([name]) => name.startsWith(prefix))
      .map(([name, term]) => [name.slice(prefix.length), term]),
  );
}

function recordField(
  expression: Expression,
  shape: Record<string, string>,
  field: string,
  spec: Spec,
): Expression {
  if (expression.kind === "none" && optionType(spec.signature.returns)) {
    return shape[field] === "boolean"
      ? { kind: "boolean", value: false }
      : { kind: "integer", value: "0" };
  }
  if (expression.kind === "if") {
    return {
      kind: "if",
      condition: expression.condition,
      yes: recordField(expression.yes, shape, field, spec),
      no: recordField(expression.no, shape, field, spec),
    };
  }
  if (expression.kind === "name") {
    const parameter = spec.signature.parameters.find(({ name }) =>
      name === expression.name
    );
    if (
      parameter?.type !==
        (optionType(spec.signature.returns) ?? spec.signature.returns)
    ) {
      throw new VerificationError(
        "check",
        "A returned input record must match the declared record type.",
      );
    }
    return { kind: "name", name: expression.name + "." + field };
  }
  if (expression.kind !== "record") {
    throw new VerificationError(
      "check",
      "Expected a plain return record with the declared fields.",
    );
  }
  if (!spec.permissions.includes("alloc")) {
    throw new VerificationError(
      "capabilities",
      "Constructing a record requires the alloc capability.",
    );
  }
  const values = new Map(
    expression.fields.map(({ name, value }) => [name, value]),
  );
  const value = values.get(field);
  if (
    !value || values.size !== Object.keys(shape).length ||
    [...values.keys()].some((name) => !Object.hasOwn(shape, name))
  ) {
    throw new VerificationError(
      "check",
      "Return record fields must exactly match the declared shape.",
    );
  }
  return value;
}

export function returnFields(
  expression: Expression,
  spec: Spec,
  records: RecordShapes,
): { name: string; type: string; expression: Expression }[] {
  const type = spec.signature.returns;
  if (type === "void") return [];
  const optional = optionType(type);
  const shape = fields(optional ?? type, records);
  if (!shape) {
    if (optional) {
      throw new VerificationError(
        "check",
        `Unknown optional record type ${optional}.`,
      );
    }
    return [{ name: "result", type, expression }];
  }
  const prefix = optional ? "result#payload." : "result.";
  const fieldsToCheck = Object.entries(shape).map(([name, type]) => ({
    name: prefix + name,
    type,
    expression: recordField(expression, shape, name, spec),
  }));
  if (optional) {
    fieldsToCheck.push({
      name: "result#present",
      type: "boolean",
      expression: presence(expression),
    });
  }
  return fieldsToCheck;
}

function presence(expression: Expression): Expression {
  if (expression.kind !== "if") {
    return { kind: "boolean", value: expression.kind !== "none" };
  }
  return {
    ...expression,
    yes: presence(expression.yes),
    no: presence(expression.no),
  };
}
