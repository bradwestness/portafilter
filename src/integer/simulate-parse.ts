import type { Fixture, Signature } from "../model.ts";
import {
  addFixture,
  clock,
  parseError,
  simulationBounds,
  type SourceLine,
} from "../spec-blocks.ts";
import { exampleScalar, recordValue } from "./examples.ts";
import type {
  Expression,
  IntegerCell,
  IntegerSimulation,
  IntegerSimulationItem,
} from "./expression.ts";

const tick = String.fromCharCode(96);

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_$]/.test(ch);
}

function matchCloseParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "{") depth++;
    else if (ch === ")" || ch === "}") {
      depth--;
      if (depth === 0) return ch === ")" ? index : -1;
    }
  }
  return -1;
}

export function splitArgs(text: string): string[] {
  if (!text.trim()) return [];
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index++) {
    const ch = text[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "{") depth++;
    else if (ch === ")" || ch === "}") depth--;
    else if (depth === 0 && ch === ",") {
      args.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

function tryExtractCalls(
  body: string,
  name: string,
  line: SourceLine,
): { rawArgs: string; rewritten: string } | undefined {
  const matches: { start: number; end: number; rawArgs: string }[] = [];
  let quote: string | undefined;
  for (let index = 0; index < body.length; index++) {
    const ch = body[index] ?? "";
    if (quote) {
      if (ch === "\\") index++;
      else if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (
      body.startsWith(name, index) &&
      !isWordChar(body[index - 1]) &&
      !isWordChar(body[index + name.length])
    ) {
      let open = index + name.length;
      while (body[open] === " " || body[open] === "\t") open++;
      if (body[open] !== "(") continue;
      const close = matchCloseParen(body, open);
      if (close < 0) parseError(line, "Unclosed call in simulation property.");
      matches.push({
        start: index,
        end: close + 1,
        rawArgs: body.slice(open + 1, close),
      });
      index = close;
    }
  }
  const first = matches[0];
  if (!first) return undefined;
  if (matches.some((item) => item.rawArgs.trim() !== first.rawArgs.trim())) {
    parseError(
      line,
      "Expected one concrete invocation per simulation property.",
    );
  }
  let rewritten = body;
  for (let index = matches.length - 1; index >= 0; index--) {
    const item = matches[index];
    if (!item) continue;
    rewritten = rewritten.slice(0, item.start) + "result" +
      rewritten.slice(item.end);
  }
  return { rawArgs: first.rawArgs, rewritten };
}

function parseCallArgs(
  rawArgs: string,
  line: SourceLine,
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
): IntegerCell[] {
  const parts = splitArgs(rawArgs);
  if (parts.length !== signature.parameters.length) {
    parseError(
      line,
      "Expected concrete arguments matching the function signature.",
    );
  }
  const scalar = (text: string) => exampleScalar(text, line.line, constants);
  return signature.parameters.map(({ type }, index) =>
    recordValue(parts[index] ?? "", line.line, type, scalar)
  );
}

function parseLetItem(
  trimmed: string,
  line: SourceLine,
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
  bound: Set<string>,
  parse: (text: string, line: number, scope: ReadonlySet<string>) => Expression,
): IntegerSimulationItem {
  const match = /^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(trimmed);
  const name = match?.[1];
  const rhs = match?.[2]?.trim();
  if (!name || !rhs) parseError(line, "Malformed simulation let binding.");
  if (name === "result") {
    parseError(line, "Simulation let binding cannot use reserved name result.");
  }
  if (bound.has(name)) {
    parseError(line, `Duplicate simulation let binding ${name}.`);
  }
  const extracted = tryExtractCalls(rhs, signature.name, line);
  const item: IntegerSimulationItem = extracted
    ? {
      kind: "let",
      line: line.line,
      name,
      args: parseCallArgs(extracted.rawArgs, line, signature, constants),
      expression: parse(
        extracted.rewritten,
        line.line,
        new Set([...bound, "result"]),
      ),
    }
    : {
      kind: "let",
      line: line.line,
      name,
      expression: parse(rhs, line.line, bound),
    };
  bound.add(name);
  return item;
}

export function parseIntegerSimulation(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
  parse: (text: string, line: number, scope: ReadonlySet<string>) => Expression,
): IntegerSimulation {
  const { seeds, start } = simulationBounds(heading);
  const fixtures: Fixture[] = [];
  const items: IntegerSimulationItem[] = [];
  const bound = new Set<string>();
  let timestamp: number | undefined;
  let properties = 0;
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(tick);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted simulation clause.");
    }
    if (directive === "- Given ") {
      if (items.length) {
        parseError(
          line,
          "Simulation Given setup must precede bindings and properties.",
        );
      }
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else addFixture(fixtures, body, line);
    } else if (directive === "- ") {
      const trimmed = body.trim();
      if (trimmed === "let" || trimmed.startsWith("let ")) {
        items.push(
          parseLetItem(trimmed, line, signature, constants, bound, parse),
        );
        continue;
      }
      properties++;
      const extracted = tryExtractCalls(trimmed, signature.name, line);
      if (extracted) {
        items.push({
          kind: "property",
          line: line.line,
          args: parseCallArgs(extracted.rawArgs, line, signature, constants),
          condition: parse(
            extracted.rewritten,
            line.line,
            new Set([...bound, "result"]),
          ),
        });
      } else if (bound.size) {
        items.push({
          kind: "property",
          line: line.line,
          condition: parse(trimmed, line.line, bound),
        });
      } else {
        parseError(
          line,
          "Expected a simulation property calling the exported function.",
        );
      }
    } else {
      parseError(line, "Expected simulation setup followed by properties.");
    }
  }
  if (!properties) parseError(heading, "Simulation needs a property.");
  return {
    line: heading.line,
    seeds,
    start,
    clock: timestamp ?? 0,
    fixtures,
    items,
  };
}
