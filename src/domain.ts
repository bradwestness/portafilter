import {
  type Inputs,
  type Scalar,
  type Signature,
  VerificationError,
} from "./model.ts";

export type Domain = "number" | "string" | "boolean" | readonly string[];

export function domain(
  type: string,
  aliases: Record<string, string[]>,
): Domain {
  if (type === "number" || type === "string" || type === "boolean") return type;
  const finite = Object.hasOwn(aliases, type) ? aliases[type] : undefined;
  if (!finite?.length) {
    throw new VerificationError(
      "check",
      `Unsupported parameter domain ${type}.`,
    );
  }
  return finite;
}

export function accepts(domain: Domain, value: Scalar): boolean {
  if (domain === "number") return typeof value === "number";
  if (domain === "string") return typeof value === "string";
  if (domain === "boolean") return typeof value === "boolean";
  return typeof value === "string" && domain.includes(value);
}

export function bind(signature: Signature, args: readonly Scalar[]): Inputs {
  if (signature.parameters.length !== args.length) {
    throw new VerificationError(
      "check",
      "Argument count does not match the signature.",
    );
  }
  return Object.fromEntries(signature.parameters.map(({ name }, index) => {
    const value = args[index];
    if (value === undefined) {
      throw new VerificationError("check", "Missing argument.");
    }
    return [name, value];
  }));
}

export function signatureKey(signature: Signature): string {
  return JSON.stringify([
    signature.name,
    signature.parameters.map(({ name, type }) => [name, type]),
    signature.returns,
  ]);
}
