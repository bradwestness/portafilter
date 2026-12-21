import { modulePaths } from "./workspace.ts";
import {
  type CaseCell,
  type ConcreteCase,
  type Example,
  type Scalar,
  type Signature,
  type Value,
  VerificationError,
} from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";
import { type Constants, parseValue } from "./spec-syntax.ts";

const TICK = String.fromCharCode(96);

export function parseCaseCell(
  text: string,
  line: SourceLine,
  constants: Constants,
): CaseCell {
  const value = text.startsWith(TICK) && text.endsWith(TICK)
    ? text.slice(1, -1)
    : text;
  const file = /^@file\(("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\)$/.exec(value)
    ?.[1];
  if (!file) {
    return { kind: "value", value: parseValue(value, line.line, constants) };
  }
  const path = parseValue(file, line.line);
  if (
    typeof path !== "string" || !path || path !== path.trim() ||
    /[:\\]/.test(path) || path.startsWith("/") ||
    [...path].some((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
    ) ||
    path.split("/").some((segment) => !segment || segment === "..")
  ) {
    return parseError(line, "Unsafe spec-local fixture path.");
  }
  return { kind: "file", path };
}

function textBlock(
  lines: SourceLine[],
  start: number,
  source: readonly string[],
): { value: string; next: number } {
  const opening = lines[start];
  const header = opening &&
    /^(`{3,}|~{3,})(?:text|txt)?$/.exec(opening.text)?.[1];
  if (!opening || !header) {
    throw new VerificationError(
      "parse",
      "Expected a fenced text case value.",
      opening?.line,
    );
  }
  const index = lines.findIndex(({ text }, index) =>
    index > start && text.startsWith(header) && /^(`+|~+)$/.test(text)
  );
  const closing = lines[index];
  if (!closing) return parseError(opening, "Unclosed case fence.");
  return {
    value: source.slice(opening.line, closing.line - 1).join("\n"),
    next: index,
  };
}

export function parseCase(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
  constants: Constants,
  source: readonly string[],
): ConcreteCase {
  return namedCase(
    lines,
    heading,
    signature,
    source,
    (_name, value, line) => parseCaseCell(value, line, constants),
    (_name, value) => ({ kind: "value", value }),
  );
}

export function namedCase<T>(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
  source: readonly string[],
  inlineCell: (name: string, value: string, line: SourceLine) => T,
  fencedCell: (name: string, value: string, line: SourceLine) => T,
): { line: number; args: T[]; expected: T } {
  const values = new Map<string, T>();
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line) continue;
    const [prefix, name, rest, ...extra] = line.text.split(TICK);
    if (
      prefix !== "- " || !name || !rest?.startsWith(":") || values.has(name)
    ) {
      return parseError(line, "Expected a unique named case value.");
    }
    const inline = [rest.slice(1), ...extra].join(TICK).trim();
    const isMeta = ["seed", "stdin", "stdout", "stderr"].includes(name);
    if (inline) {
      if (isMeta) {
        const raw = inline.startsWith(TICK) && inline.endsWith(TICK)
          ? inline.slice(1, -1)
          : inline;
        if (
          (name === "stdout" || name === "stderr") &&
          !['""', "''", 'b""', "b''"].includes(raw)
        ) {
          parseError(line, `Pure examples support only empty ${name}.`);
        }
        values.set(name, undefined as unknown as T);
      } else values.set(name, inlineCell(name, inline, line));
    } else {
      const block = textBlock(lines, index + 1, source);
      if (isMeta) {
        if ((name === "stdout" || name === "stderr") && block.value !== "") {
          parseError(line, `Pure examples support only empty ${name}.`);
        }
        values.set(name, undefined as unknown as T);
      } else values.set(name, fencedCell(name, block.value, line));
      index = block.next;
    }
  }
  const names = signature.parameters.map(({ name }) => name);
  const metadata = new Set(["seed", "stdin", "stdout", "stderr"]);
  const expected = values.get("returns");
  const known = new Set([...names, "returns", ...metadata]);
  if (
    expected === undefined ||
    [...values.keys()].some((key) => !known.has(key))
  ) {
    return parseError(heading, "Expected case arguments and returns.");
  }
  const args = names.map((name) => {
    const value = values.get(name);
    return value === undefined
      ? parseError(heading, `Case needs ${name}.`)
      : value;
  });
  return { line: heading.line, args, expected };
}

export async function readFixtureBytes(
  path: string,
  name: string,
  line: number,
): Promise<Uint8Array> {
  const { parent } = modulePaths(path);
  const root = await Deno.realPath(parent || ".");
  const file = await Deno.realPath(`${parent}${name}`).catch(
    (error: unknown) => {
      if (error instanceof Deno.errors.NotFound) {
        throw new VerificationError(
          "scenario",
          "Fixture file was not found.",
          line,
        );
      }
      throw error;
    },
  );
  const separator = Deno.build.os === "windows" ? "\\" : "/";
  const prefix = root.endsWith(separator) ? root : root + separator;
  if (!file.startsWith(prefix) || !(await Deno.stat(file)).isFile) {
    throw new VerificationError(
      "scenario",
      "Fixture must resolve to a file within the spec directory.",
      line,
    );
  }
  try {
    return await Deno.readFile(file);
  } catch {
    throw new VerificationError(
      "scenario",
      "Expected a readable fixture file.",
      line,
    );
  }
}

async function resolve(
  path: string,
  input: CaseCell,
  line: number,
): Promise<Value> {
  if (input.kind === "value") return input.value;
  const bytes = await readFixtureBytes(path, input.path, line);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new VerificationError(
      "scenario",
      "Expected a UTF-8 text fixture.",
      line,
    );
  }
}

export function resolveCases(
  path: string,
  cases: ConcreteCase[],
): Promise<Example[]> {
  return Promise.all(cases.map(async (example) => {
    const args = await Promise.all(
      example.args.map(async (value): Promise<Scalar> => {
        const input = await resolve(path, value, example.line);
        if (typeof input === "object") {
          throw new VerificationError(
            "check",
            "Case arguments must be scalars.",
            example.line,
          );
        }
        return input;
      }),
    );
    return {
      line: example.line,
      seed: example.seed,
      args,
      expected: await resolve(path, example.expected, example.line),
    };
  }));
}
