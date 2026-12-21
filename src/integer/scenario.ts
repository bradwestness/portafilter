import { text as quotedText } from "../host-clauses.ts";
import {
  type Diagnostic,
  type Signature,
  VerificationError,
} from "../model.ts";
import { parseError, type SourceLine } from "../spec-blocks.ts";
import { exampleScalar, recordValue } from "./examples.ts";
import type {
  Expression,
  IntegerCell,
  IntegerScenario,
  IntegerScenarioStep,
  IntegerValue,
} from "./expression.ts";
import type { IntegerUnit } from "./graph.ts";
import { splitArgs } from "./simulate-parse.ts";
import { executeInputs, matchExample, valid } from "./verify.ts";

const TICK = String.fromCharCode(96);

function parseCallArgs(
  body: string,
  line: SourceLine,
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
): IntegerCell[] {
  const prefix = signature.name + "(";
  if (!body.startsWith(prefix) || !body.endsWith(")")) {
    return parseError(line, "Expected a call to the scenario export.");
  }
  const raw = splitArgs(body.slice(prefix.length, -1));
  if (raw.length !== signature.parameters.length) {
    return parseError(line, "Expected one argument per parameter.");
  }
  const scalar = (v: string) => exampleScalar(v, line.line, constants);
  return signature.parameters.map((param, idx) =>
    recordValue(raw[idx] ?? "", line.line, param.type, scalar)
  );
}

function parseThenStep(
  body: string,
  line: SourceLine,
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
): IntegerScenarioStep {
  if (body.startsWith("returns == ")) {
    const scalar = (v: string) => exampleScalar(v, line.line, constants);
    return {
      kind: "returns",
      line: line.line,
      expected: recordValue(
        body.slice(11).trim(),
        line.line,
        signature.returns,
        scalar,
      ),
    };
  }
  for (const stream of ["stdout", "stderr"] as const) {
    if (body.startsWith(`${stream} == `)) {
      return {
        kind: stream,
        line: line.line,
        mode: "equals",
        expected: quotedText(body.slice(stream.length + 4), line),
      };
    }
    if (body.startsWith(`${stream} contains `)) {
      return {
        kind: stream,
        line: line.line,
        mode: "contains",
        expected: quotedText(body.slice(stream.length + 10), line),
      };
    }
  }
  return parseError(line, "Unsupported integer scenario assertion.");
}

export function parseIntegerScenario(
  heading: SourceLine,
  lines: SourceLine[],
  signature: Signature,
  constants: ReadonlyMap<string, Expression>,
): IntegerScenario {
  const title = heading.text.slice("#### Scenario: ".length).trim();
  if (!title) parseError(heading, "Expected a scenario title.");
  const steps: IntegerScenarioStep[] = [];
  let usesIo = false;
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(TICK);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted scenario clause.");
    }
    if (directive === "- Given ") {
      if (body.startsWith("stdin = ")) {
        quotedText(body.slice(8), line);
        usesIo = true;
      }
      continue;
    }
    if (directive === "- When ") {
      if (body.startsWith("advance_clock(")) continue;
      steps.push({
        kind: "invoke",
        line: line.line,
        args: parseCallArgs(body, line, signature, constants),
      });
      continue;
    }
    if (directive === "- Then ") {
      const step = parseThenStep(body, line, signature, constants);
      if (step.kind === "stdout" || step.kind === "stderr") usesIo = true;
      steps.push(step);
      continue;
    }
    parseError(line, "Expected Given, When, or Then.");
  }
  return { line: heading.line, title, usesIo, steps };
}

function asIntegerValue(cell: IntegerCell, line: number): IntegerValue {
  if (
    cell !== null && typeof cell === "object" && "fixturePath" in cell
  ) {
    throw new VerificationError(
      "scenario",
      "File fixtures are not supported in integer scenario steps.",
      line,
    );
  }
  return cell;
}

export async function checkIntegerScenarios(
  temp: string,
  index: number,
  unit: IntegerUnit,
): Promise<{ scenarios: number; failure?: Diagnostic }> {
  const scenarios = unit.spec.integers?.scenarios ?? [];
  if (!scenarios.length) return { scenarios: 0 };
  for (const [sIdx, scenario] of scenarios.entries()) {
    const calls: IntegerValue[][] = [];
    for (const step of scenario.steps) {
      if (step.kind !== "invoke") continue;
      const args = step.args.map((cell) => asIntegerValue(cell, step.line));
      unit.spec.signature.parameters.forEach(({ name, type }, idx) => {
        if (!valid(args[idx], type, unit.records)) {
          throw new VerificationError(
            "scenario",
            `Invalid scenario argument for ${name}.`,
            step.line,
          );
        }
      });
      calls.push(args);
    }
    const outputs = calls.length
      ? await executeInputs(
        temp,
        `integer-scenario-${index}-${sIdx}`,
        unit.spec,
        unit.runnerModule,
        calls,
      )
      : [];
    let callCursor = -1;
    for (const step of scenario.steps) {
      if (step.kind === "invoke") {
        callCursor++;
        continue;
      }
      if (step.kind === "returns") {
        const expected = asIntegerValue(step.expected, step.line);
        const actual = outputs[callCursor];
        if (actual === undefined || !matchExample(actual, expected)) {
          return {
            scenarios: sIdx,
            failure: {
              stage: "scenario",
              severity: "error",
              line: step.line,
              message: `Scenario "${scenario.title}" return value mismatch.`,
            },
          };
        }
        continue;
      }
      const actualStream = "";
      const matched = step.mode === "equals"
        ? actualStream === step.expected
        : actualStream.includes(step.expected);
      if (!matched) {
        return {
          scenarios: sIdx,
          failure: {
            stage: "scenario",
            severity: "error",
            line: step.line,
            message: `Scenario "${scenario.title}" ${step.kind} mismatch.`,
          },
        };
      }
    }
  }
  return { scenarios: scenarios.length };
}
