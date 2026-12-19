import {
  injectedHost,
  quotedText,
  stateAssertion,
  storageFixture,
  text as string,
} from "./host-clauses.ts";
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
import { parseArguments, parseCondition, parseValue } from "./spec-syntax.ts";
import { parseBytes } from "./integer/bytes.ts";

export interface SourceLine {
  text: string;
  line: number;
}

export function parseError(line: SourceLine, message: string): never {
  throw new VerificationError("parse", message, line.line);
}

export function fencedSections(
  lines: SourceLine[],
  level: string,
): SourceLine[][] {
  const sections: SourceLine[][] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const mark = /^(`{3,}|~{3,})/.exec(line.text)?.[0];
    if (!fence && line.text.startsWith(level + " ")) sections.push([]);
    sections.at(-1)?.push(line);
    if (!fence && mark) fence = mark;
    else if (fence && mark && mark.startsWith(fence) && line.text === mark) {
      fence = undefined;
    }
  }
  return sections;
}

const NAME = "[A-Za-z_$][\\w$]*";
const EDGE = new RegExp(`^(${NAME})\\s+-->\\s+(${NAME})\\s*:\\s*(${NAME})$`);
const START = new RegExp(`^\\[\\*\\]\\s+-->\\s+(${NAME})$`);
const END = new RegExp(`^(${NAME})\\s+-->\\s+\\[\\*\\]$`);
const FENCE = String.fromCharCode(96).repeat(3);

function machineDirectives(machine: Machine, lines: SourceLine[]): void {
  for (const line of lines) {
    const [, directive, value] =
      /^- (Terminal check|Accepted|Rejected): `([A-Za-z_][\w]*)`$/.exec(
        line.text,
      ) ?? [];
    if (!value) parseError(line, "Unsupported state machine directive.");
    const field = directive === "Rejected"
      ? "rejected"
      : directive === "Accepted"
      ? "accepted"
      : "terminalCheck";
    if (machine[field]) parseError(line, "Duplicate state machine directive.");
    machine[field] = value;
  }
}

export function parseMachine(
  lines: SourceLine[],
  heading: SourceLine,
): Machine {
  const start = lines.findIndex(({ text }) => text === FENCE + "mermaid");
  if (start < 0) {
    return parseError(heading, "Expected a Mermaid state diagram.");
  }
  const [fence, kind, ...body] = lines.slice(start);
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
  machineDirectives(machine, lines.slice(0, start));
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
const METHOD = "(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)";
const HTTP_BODY = `b?${quotedText}`;
const HTTP = new RegExp(
  `^http ${METHOD} (${quotedText}) -> (\\d{3}) (${HTTP_BODY})$`,
);
const TIMEOUT = new RegExp(`^http ${METHOD} (${quotedText}) -> timeout$`);
const CALL = new RegExp(
  `^http ${METHOD} (${quotedText}) was (not )?called(?: with (${HTTP_BODY}))?$`,
);

function httpBody(input: string, line: SourceLine): string | number[] {
  if (!input.startsWith("b")) return string(input, line);
  try {
    return parseBytes(input).bytes;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return parseError(line, error.message);
  }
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

export function clock(input: string, line: SourceLine): number {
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
  const store = storageFixture(input, line);
  if (store) return store;
  const [, timeoutMethod, timeout] = TIMEOUT.exec(input) ?? [];
  if (timeout && timeoutMethod) {
    return { kind: "timeout", method: timeoutMethod, url: url(timeout, line) };
  }
  const [, method, address, rawStatus, body] = HTTP.exec(input) ?? [];
  const status = Number(rawStatus);
  if (!method || !address || !body || status < 200 || status > 599) {
    return parseError(
      line,
      "Expected an HTTP response fixture with status 200–599 and a quoted body.",
    );
  }
  const payload = httpBody(body, line);
  if (method === "HEAD" && payload.length) {
    parseError(line, "An HTTP HEAD response cannot have a body.");
  }
  if ([204, 205, 304].includes(status) && payload.length) {
    parseError(line, "This HTTP status cannot have a body.");
  }
  return {
    kind: "response",
    method,
    url: url(address, line),
    status,
    body: payload,
  };
}

export function addFixture(
  fixtures: Fixture[],
  input: string,
  line: SourceLine,
): void {
  const value = fixture(input, line);
  if (
    value.kind === "store" &&
    fixtures.some((other) =>
      other.kind === "store" && other.capability === value.capability &&
      other.key === value.key
    )
  ) parseError(line, "A storage key can be initialized only once per run.");
  fixtures.push(value);
}

function invocation(
  body: string,
  line: SourceLine,
  signature: Signature,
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
  const prefix = signature.name + "(";
  if (!body.startsWith(prefix) || !body.endsWith(")")) {
    return parseError(line, "Expected a call to the scenario export.");
  }
  return {
    kind: "invoke",
    line: line.line,
    args: scenarioArguments(body.slice(prefix.length, -1), line, signature),
  };
}

function scenarioArguments(
  input: string,
  line: SourceLine,
  signature: Signature,
) {
  if (!injectedHost(signature)) return [url(input, line)];
  const parameters = signature.parameters.slice(0, -1);
  const args = parseArguments(input, line.line);
  if (
    args.length !== parameters.length ||
    parameters.some(({ type }, index) => type !== typeof args[index])
  ) {
    return parseError(
      line,
      "Expected concrete arguments matching the virtual host function signature.",
    );
  }
  return args;
}

function assertion(body: string, line: SourceLine): ScenarioStep {
  if (body.startsWith("returns == ")) {
    return {
      kind: "returns",
      line: line.line,
      expected: parseValue(body.slice(11), line.line),
    };
  }
  if (body.startsWith("returns contains ")) {
    return {
      kind: "contains",
      line: line.line,
      expected: string(body.slice(17), line),
    };
  }
  const state = stateAssertion(body, line);
  if (state) return state;
  const [, method, address, negated, payload] = CALL.exec(body) ?? [];
  if (!method || !address || negated && payload) {
    return parseError(line, "Expected a return or HTTP call assertion.");
  }
  return {
    kind: "called",
    line: line.line,
    method,
    url: url(address, line),
    called: negated === undefined,
    body: payload === undefined ? undefined : requestBytes(payload, line),
  };
}

function requestBytes(input: string, line: SourceLine): number[] {
  const body = httpBody(input, line);
  return typeof body === "string" ? [...new TextEncoder().encode(body)] : body;
}

function scenarioSeed(body: string, line: SourceLine): number {
  const seed = Number(body.slice(7));
  if (!/^seed = \d+$/.test(body) || !Number.isSafeInteger(seed)) {
    return parseError(
      line,
      "Expected a non-negative safe integer scenario seed.",
    );
  }
  return seed;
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
  let seed: number | undefined;
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(TICK);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted scenario clause.");
    }
    if (directive === "- Given " && !steps.length) {
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else if (body.startsWith("seed = ") && seed === undefined) {
        seed = scenarioSeed(body, line);
      } else addFixture(fixtures, body, line);
    } else if (directive === "- When ") {
      const step = invocation(body, line, signature);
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
    !invoked ||
    !steps.some(({ kind }) => kind !== "invoke" && kind !== "advance")
  ) {
    return parseError(
      heading,
      "A scenario needs an invocation and an assertion.",
    );
  }
  return {
    title,
    seed: seed ?? 0,
    line: heading.line,
    clock: timestamp ?? 0,
    fixtures,
    steps,
  };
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
    "^" + signature.name + "\\(((?:" + quotedText + "|[^\"'()])*)\\)(.*)$",
  );
  for (const line of lines) {
    const [directive, body, end, ...extra] = inlineSimulation(line);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted simulation clause.");
    }
    if (directive === "- Given " && !properties.length) {
      if (body.startsWith("clock = ") && timestamp === undefined) {
        timestamp = clock(body.slice(8), line);
      } else addFixture(fixtures, body, line);
    } else if (directive === "- ") {
      const [, address, comparison] = method.exec(body) ?? [];
      if (address === undefined || !comparison) {
        parseError(
          line,
          "Expected a simulation property beginning with the exported call.",
        );
      }
      properties.push({
        line: line.line,
        args: scenarioArguments(address, line, signature),
        condition: parseCondition("result" + comparison, [], true, line.line),
      });
    } else {parseError(
        line,
        "Expected simulation setup followed by properties.",
      );}
  }
  if (!properties.length) {
    return parseError(heading, "Simulation needs a property.");
  }
  return {
    line: heading.line,
    start,
    seeds,
    clock: timestamp ?? 0,
    fixtures,
    properties,
  };
}

export function simulationBounds(
  heading: SourceLine,
): { seeds: number; start: bigint } {
  const [, count, first] =
    /^#### Simulate \((\d+) seeds?(?:, seed_start: (\d+))?\)$/.exec(
      heading.text,
    ) ?? [];
  const seeds = Number(count);
  const start = BigInt(first ?? 1);
  if (
    !Number.isInteger(seeds) || seeds < 1 || seeds > 10_000 ||
    start + BigInt(seeds - 1) > 9223372036854775807n
  ) {
    return parseError(
      heading,
      "Expected 1–10000 simulation seeds within the nonnegative signed 64-bit range.",
    );
  }
  return { seeds, start };
}

function inlineSimulation(line: SourceLine): string[] {
  return line.text.split(TICK);
}
