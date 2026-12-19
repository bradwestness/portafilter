import { VerificationError } from "../model.ts";
import { arrayElementWidth } from "./arrays.ts";
import { integerWidth } from "./expression.ts";
import { findCall, type IntegerUnit } from "./graph.ts";
import { widthOf, widthsOf } from "./proof.ts";
import { Encoder, sort, type Term, widthGuard, within } from "./smt.ts";

export type PortableCall = (
  name: string,
  args: Term[],
  guard: string,
  obligations: Encoder,
) => Term;

function abiSort(type: string): Term["sort"] {
  if (type === "boolean") return "Bool";
  if (type === "bytes") return "Bytes";
  if (arrayElementWidth(type)) return "Array";
  if (integerWidth(type)) return "Int";
  throw new VerificationError(
    "dependencies",
    "Portable calls currently accept scalar, byte, and array ABI types.",
  );
}

export function callEncoder(root: IntegerUnit): PortableCall {
  let visits = 0;

  const from =
    (caller: IntegerUnit): PortableCall => (name, args, guard, parent) => {
      if (++visits > 512) {
        throw new VerificationError(
          "proof",
          "The portable call tree exceeds 512 inlined calls.",
        );
      }
      const { unit, boundary } = findCall(caller, name);
      const { parameters, returns } = unit.fn.signature;
      if (parameters.length !== args.length) {
        throw new VerificationError(
          "check",
          `Argument count does not match ${name}.`,
        );
      }
      const bindings = new Map(
        parameters.map(({ name: parameter, type }, index) => {
          const value = args[index];
          if (!value) {
            throw new VerificationError(
              "check",
              "Missing portable call argument.",
            );
          }
          const code = sort(value, abiSort(type));
          const width = integerWidth(type);
          if (width && value.bits?.width !== width) {
            parent.require(
              within(code, width),
              guard,
              `Argument ${parameter} exceeds signed i${width} in call to ${name}.`,
            );
          }
          if (type === "bytes") {
            parent.require(
              widthGuard(code),
              guard,
              `Byte length exceeds the portable call domain for ${name}.`,
            );
          }
          return [parameter, width ? { ...value, width } : value];
        }),
      );

      const allowedWidths = widthsOf(unit.spec, unit.records);
      const width = widthOf(unit.spec, unit.records);
      for (const contract of boundary ? [unit.spec, boundary] : [unit.spec]) {
        const context = new Encoder(
          contract.overflow,
          width,
          false,
          undefined,
          undefined,
          allowedWidths,
        );
        for (const { condition } of contract.integers?.requires ?? []) {
          const test = sort(context.encode(condition, bindings, guard), "Bool");
          parent.require(
            test,
            guard,
            `Portable call violates a Given clause for ${name}.`,
          );
        }
        parent.obligations.push(...context.obligations);
      }

      const executable = new Encoder(
        unit.spec.overflow,
        width,
        !unit.attested,
        unit.attested ? undefined : from(unit),
        undefined,
        allowedWidths,
      );
      const result = executable.encode(unit.fn.body, bindings, guard);
      const code = sort(result, abiSort(returns));
      const returnWidth = integerWidth(returns);
      if (returnWidth && result.bits?.width !== returnWidth) {
        executable.require(
          within(code, returnWidth),
          guard,
          `Portable return from ${name} exceeds signed i${returnWidth}.`,
        );
      }
      parent.obligations.push(...executable.obligations);
      return returnWidth ? { ...result, width: returnWidth } : result;
    };

  return from(root);
}
