import type { Fixture, ScenarioStep, Signature } from "./model.ts";
import type { SourceLine } from "./spec-blocks.ts";
import { VerificationError } from "./model.ts";

function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}
import { parseInput } from "./spec-syntax.ts";

export const quotedText = String.raw`(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')`;
const state = new RegExp(`^(db|fs)\\[(${quotedText})\\] (.+)$`);

export function injectedHost(signature: Signature): boolean {
  return signature.parameters.at(-1)?.type === "Host";
}

export function text(input: string, line: SourceLine): string {
  const value = parseInput(input, line.line);
  if (typeof value !== "string") {
    return parseError(line, "Expected a quoted string.");
  }
  return value;
}

function storage(input: string, line: SourceLine): {
  capability: "db" | "fs";
  name: string;
  tail: string;
} | undefined {
  const [, capability, key, tail] = state.exec(input) ?? [];
  if ((capability !== "db" && capability !== "fs") || !key || !tail) return;
  const name = text(key, line);
  if (
    capability === "fs" && (
      !name || name !== name.trim() || /[:\\]/.test(name) ||
      name.split("/").some((part) => !part || part === ".." || part === ".") ||
      [...name].some((char) =>
        char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
      )
    )
  ) {
    parseError(
      line,
      "Virtual filesystem paths must be confined relative paths.",
    );
  }
  return { capability, name, tail };
}

export function storageFixture(
  input: string,
  line: SourceLine,
): Fixture | undefined {
  if (input.startsWith("stdin = ")) {
    return { kind: "stdin", value: text(input.slice(8), line) };
  }
  const store = storage(input, line);
  if (!store) return;
  const { capability, name, tail } = store;
  if (tail === "is absent") {
    return { kind: "store", capability, key: name, value: null };
  }
  if (!tail.startsWith("= ")) {
    return parseError(line, "Expected storage setup equality or absence.");
  }
  return {
    kind: "store",
    capability,
    key: name,
    value: text(tail.slice(2), line),
  };
}

export function stateAssertion(
  input: string,
  line: SourceLine,
): ScenarioStep | undefined {
  const out = /^(stdout|stderr) (==|contains) (.+)$/.exec(input);
  if (out?.[1] && out[2] && out[3]) {
    return {
      kind: out[1] as "stdout" | "stderr",
      line: line.line,
      contains: out[2] === "contains",
      expected: text(out[3], line),
    };
  }
  const store = storage(input, line);
  if (!store) return;
  const { capability, name, tail } = store;
  if (tail === "is absent") {
    return {
      kind: "store",
      line: line.line,
      capability,
      key: name,
      expected: null,
    };
  }
  if (!tail.startsWith("== ")) {
    return parseError(line, "Expected storage assertion equality or absence.");
  }
  return {
    kind: "store",
    line: line.line,
    capability,
    key: name,
    expected: text(tail.slice(3), line),
  };
}
