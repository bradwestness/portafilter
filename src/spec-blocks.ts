import {
  type Fixture,
  type Machine,
  type Scenario,
  type ScenarioStep,
  type Signature,
  type Simulation,
  type Transition,
  VerificationError,
} from "./model.ts";
import { parseCondition, parseInput, parseValue } from "./spec-syntax.ts";

export interface SourceLine {
  text: string;
  line: number;
}

export function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

const NAME = "[A-Za-z_$][\\w$]*";
const EDGE = new RegExp(`^(${NAME})\\s+-->\\s+(${NAME})\\s*:\\s*(${NAME})$`);
const START = new RegExp(`^\\[\\*\\]\\s+-->\\s+(${NAME})$`);
const END = new RegExp(`^(${NAME})\\s+-->\\s+\\[\\*\\]$`);
const FENCE = String.fromCharCode(96).repeat(3);

export function parseMachine(
  lines: SourceLine[],
  heading: SourceLine,
): Machine {
  const [fence, kind, ...body] = lines;
  if (
    fence?.text !== FENCE + "mermaid" || kind?.text !== "stateDiagram-v2" ||
    body.pop()?.text !== FENCE
  ) {
    return parseError(heading, "Expected a fenced Mermaid stateDiagram-v2.");
  }
  const machine: Machine = {
    line: heading.line,
    terminal: [],
    transitions: [],
  };
  const keys = new Set<string>();
  for (const line of body) {
    const initial = START.exec(line.text)?.[1];
    const terminal = END.exec(line.text)?.[1];
    if (initial) {
      if (machine.initial) parseError(line, "Duplicate initial state.");
      machine.initial = initial;
    } else if (terminal) {
      if (machine.terminal.includes(terminal)) {
        parseError(line, "Duplicate terminal marker.");
      }
      machine.terminal.push(terminal);
    } else {
      const [, from, to, event] = EDGE.exec(line.text) ?? [];
      if (!from || !to || !event) {
        parseError(line, "Expected a state transition.");
      }
      const key = `${from}:${event}`;
      if (keys.has(key)) {
        parseError(line, "Duplicate state and event transition.");
      }
      keys.add(key);
      machine.transitions.push(
        { from, to, event, line: line.line } satisfies Transition,
      );
    }
  }
  if (!machine.transitions.length) {
    parseError(heading, "Expected a state transition.");
  }
  return machine;
}

const TICK = String.fromCharCode(96);
const STRING = String.raw`"[^"\\]*(?:\\.[^"\\]*)*"`;
const HTTP = new RegExp(`^http GET (${STRING}) -> (\\d{3}) (${STRING})$`);
const TIMEOUT = new RegExp(`^http GET (${STRING}) -> timeout$`);
const CALL = new RegExp(`^http GET (${STRING}) was (not )?called$`);

function string(input: string, line: SourceLine): string {
  const value = parseInput(input, line.line);
  if (typeof value !== "string") {
    return parseError(line, "Expected a quoted string.");
  }
  return value;
}

function url(input: string, line: SourceLine): string {
  try {
    const value = new URL(string(input, line));
    if (value.protocol === "https:" || value.protocol === "http:") {
      return value.href;
    }
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return parseError(line, "Expected an absolute HTTP(S) URL.");
}

function clock(input: string, line: SourceLine): number {
  const stamp = string(input, line);
  const time = Date.parse(stamp);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(stamp) ||
    !Number.isFinite(time) ||
    new Date(time).toISOString().replace(/\.000Z$/, "Z") !==
      stamp.replace(/\.000Z$/, "Z")
  ) {
    return parseError(line, "Expected an RFC 3339 UTC clock value.");
  }
  return time;
}

function fixture(input: string, line: SourceLine): Fixture {
  const timeout = TIMEOUT.exec(input)?.[1];
  if (timeout) return { kind: "timeout", url: url(timeout, line) };
  const [, address, rawStatus, body] = HTTP.exec(input) ?? [];
  const status = Number(rawStatus);
  if (!address || !body || status < 200 || status > 599) {
    return parseError(
      line,
      "Expected a GET response fixture with status 200–599 and a quoted body.",
    );
  }
  const text = string(body, line);
  if ([204, 205, 304].includes(status) && text !== "") {
    parseError(line, "This HTTP status cannot have a body.");
  }
  return { kind: "response", url: url(address, line), status, body: text };
}

function invocation(
  body: string,
  line: SourceLine,
  name: string,
): ScenarioStep {
  const advance = /^advance_clock\((\d+)(ms|s|m|h)\)$/.exec(body);
  if (advance) {
    const [, value, unit] = advance;
    const scales = new Map([["ms", 1], ["s", 1000], ["m", 60000], [
      "h",
      3600000,
    ]]);
    const milliseconds = Number(value) * (scales.get(unit ?? "") ?? 0);
    if (!Number.isSafeInteger(milliseconds)) {
      parseError(line, "Clock advance exceeds the safe integer range.");
    }
    return { kind: "advance", line: line.line, milliseconds };
  }
  const prefix = name + "(";
  if (!body.startsWith(prefix) || !body.endsWith(")")) {
    return parseError(line, "Expected a call to the scenario export.");
  }
  return {
    kind: "invoke",
    line: line.line,
    url: url(body.slice(prefix.length, -1), line),
  };
}

function assertion(body: string, line: SourceLine): ScenarioStep {
  if (body.startsWith("returns == ")) {
    return {
      kind: "returns",
      line: line.line,
      expected: parseValue(body.slice(11), line.line),
    };
  }
  const call = CALL.exec(body);
  if (!call?.[1]) {
    return parseError(line, "Expected a return or HTTP call assertion.");
  }
  return {
    kind: "called",
    line: line.line,
    url: url(call[1], line),
    called: call[2] === undefined,
  };
}

export function parseScenario(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
): Scenario {
  const title = heading.text.slice("#### Scenario: ".length).trim();
  if (!title) return parseError(heading, "Expected a scenario title.");
  const fixtures: Fixture[] = [];
  const steps: ScenarioStep[] = [];
  let timestamp: number | undefined;
  let invoked = false;
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(TICK);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted scenario clause.");
    }
    if (directive === "- Given " && !steps.length) {
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else fixtures.push(fixture(body, line));
    } else if (directive === "- When ") {
      const step = invocation(body, line, signature.name);
      invoked ||= step.kind === "invoke";
      steps.push(step);
    } else if (directive === "- Then " && invoked) {
      steps.push(assertion(body, line));
    } else {parseError(
        line,
        "Expected fixture setup, an invocation, or an assertion.",
      );}
  }
  if (
    timestamp === undefined || !invoked ||
    !steps.some(({ kind }) => kind === "returns")
  ) {
    return parseError(
      heading,
      "A scenario needs a clock, an invocation, and a return assertion.",
    );
  }
  return { title, line: heading.line, clock: timestamp, fixtures, steps };
}

export function parseSimulation(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
): Simulation {
  const { seeds, start } = simulationBounds(heading);
  const fixtures: Fixture[] = [];
  const properties: Simulation["properties"] = [];
  let timestamp: number | undefined;
  const method = new RegExp(
    "^" + signature.name + "\\((" + STRING + ")\\)(.*)$",
  );
  for (const line of lines) {
    const [directive, body, end, ...extra] = inlineSimulation(line);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted simulation clause.");
    }
    if (directive === "- Given " && !properties.length) {
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else fixtures.push(fixture(body, line));
    } else if (directive === "- ") {
      const [, address, comparison] = method.exec(body) ?? [];
      if (!address || !comparison) {
        parseError(
          line,
          "Expected a simulation property beginning with the exported call.",
        );
      }
      properties.push({
        line: line.line,
        url: url(address, line),
        condition: parseCondition("result" + comparison, [], true, line.line),
      });
    } else {parseError(
        line,
        "Expected simulation setup followed by properties.",
      );}
  }
  if (timestamp === undefined || !properties.length) {
    return parseError(heading, "Simulation needs a clock and a property.");
  }
  return {
    line: heading.line,
    start,
    seeds,
    clock: timestamp,
    fixtures,
    properties,
  };
}

function simulationBounds(
  heading: SourceLine,
): { seeds: number; start: number } {
  const [, count, first] =
    /^#### Simulate \((\d+) seeds?(?:, seed_start: (\d+))?\)$/.exec(
      heading.text,
    ) ?? [];
  const seeds = Number(count);
  const start = Number(first ?? 0);
  if (
    !Number.isInteger(seeds) || seeds < 1 || seeds > 10_000 ||
    !Number.isSafeInteger(start + seeds - 1)
  ) {
    return parseError(
      heading,
      "Expected 1–10000 simulation seeds within the JavaScript safe integer range.",
    );
  }
  return { seeds, start };
}

function inlineSimulation(line: SourceLine): string[] {
  return line.text.split(TICK);
}
