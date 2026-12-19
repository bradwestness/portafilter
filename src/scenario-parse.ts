import {
  injectedHost,
  quotedText,
  stateAssertion,
  storageFixture,
  text as string,
} from "./host-clauses.ts";
import { parseBytes } from "./integer/bytes.ts";
import type {
  Fixture,
  Parameter,
  Scenario,
  ScenarioStep,
  Signature,
  Simulation,
  SimulationItem,
} from "./model.ts";
import { parseError, type SourceLine } from "./spec-blocks.ts";
import { parseArguments, parseCondition, parseValue } from "./spec-syntax.ts";

const TICK = String.fromCharCode(96);
const METHOD = "(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)";
const HTTP_BODY = `b?${quotedText}`;
const HTTP = new RegExp(
  `^http ${METHOD} (${quotedText}) -> (\\d{3}) (${HTTP_BODY})$`,
);
const TIMEOUT = new RegExp(`^http ${METHOD} (${quotedText}) -> timeout$`);
const CALL_COUNT = new RegExp(
  `^http ${METHOD} (${quotedText}) was called (\\S+) times( in last call)?$`,
);
const CALL = new RegExp(
  `^http ${METHOD} (${quotedText}) was (not )?called(?: with (${HTTP_BODY}))?$`,
);
const FAILS_WITH = new RegExp(`^fails with (${quotedText})$`);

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

function requestBytes(input: string, line: SourceLine): number[] {
  const body = httpBody(input, line);
  return typeof body === "string" ? [...new TextEncoder().encode(body)] : body;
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
  if (body === "fails" || body.startsWith("fails with")) {
    const match = FAILS_WITH.exec(body);
    if (!match?.[1]) {
      return parseError(
        line,
        'Expected fails with "<fault>" with a non-empty quoted fault name.',
      );
    }
    const fault = string(match[1], line);
    if (!fault) {
      return parseError(line, "Scenario fault name cannot be empty.");
    }
    return { kind: "failsWith", line: line.line, fault };
  }
  const state = stateAssertion(body, line);
  if (state) return state;
  const countMatch = CALL_COUNT.exec(body);
  if (countMatch) {
    const [, method, address, rawCount, lastCall] = countMatch;
    const count = Number(rawCount);
    if (
      !method || !address || !rawCount || !/^\d+$/.test(rawCount) ||
      !Number.isSafeInteger(count)
    ) {
      return parseError(
        line,
        "Expected a non-negative integer HTTP request count.",
      );
    }
    return {
      kind: "calledCount",
      line: line.line,
      method,
      url: url(address, line),
      count,
      lastCall: lastCall !== undefined,
    };
  }
  const [, method, address, negated, payload] = CALL.exec(body) ?? [];
  if (!method || !address || negated && payload) {
    return parseError(
      line,
      "Expected a return, failure, or HTTP call assertion.",
    );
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

function isAssertionStep(step: ScenarioStep): boolean {
  return step.kind !== "invoke" && step.kind !== "advance" &&
    step.kind !== "fixture";
}

interface ScenarioBuildState {
  fixtures: Fixture[];
  steps: ScenarioStep[];
  timestamp?: number;
  seed?: number;
  invoked: boolean;
}

function applyScenarioGiven(
  body: string,
  line: SourceLine,
  state: ScenarioBuildState,
): void {
  if (!state.steps.length) {
    if (body.startsWith("clock = ") && state.timestamp === undefined) {
      state.timestamp = clock(body.slice(8), line);
    } else if (body.startsWith("seed = ") && state.seed === undefined) {
      state.seed = scenarioSeed(body, line);
    } else addFixture(state.fixtures, body, line);
    return;
  }
  const mid = fixture(body, line);
  if (mid.kind === "store") {
    parseError(line, "Storage setup must precede scenario invocations.");
  }
  state.steps.push({ kind: "fixture", line: line.line, fixture: mid });
}

export function parseScenario(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
): Scenario {
  const title = heading.text.slice("#### Scenario: ".length).trim();
  if (!title) return parseError(heading, "Expected a scenario title.");
  const state: ScenarioBuildState = {
    fixtures: [],
    steps: [],
    invoked: false,
  };
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(TICK);
    if (!body || end !== "" || extra.length) {
      parseError(line, "Expected a quoted scenario clause.");
    }
    if (directive === "- Given ") {
      applyScenarioGiven(body, line, state);
    } else if (directive === "- When ") {
      const step = invocation(body, line, signature);
      state.invoked ||= step.kind === "invoke";
      state.steps.push(step);
    } else if (directive === "- Then ") {
      const step = assertion(body, line);
      if (!state.invoked && !(step.kind === "calledCount" && step.lastCall)) {
        parseError(
          line,
          "Expected fixture setup, an invocation, or an assertion.",
        );
      }
      state.steps.push(step);
    } else {
      parseError(
        line,
        "Expected fixture setup, an invocation, or an assertion.",
      );
    }
  }
  const hasLastCallBeforeInvoke = !state.invoked &&
    state.steps.some((step) => step.kind === "calledCount" && step.lastCall);
  if (
    (!state.invoked && !hasLastCallBeforeInvoke) ||
    !state.steps.some(isAssertionStep)
  ) {
    return parseError(
      heading,
      "A scenario needs an invocation and an assertion.",
    );
  }
  return {
    title,
    seed: state.seed ?? 0,
    line: heading.line,
    clock: state.timestamp ?? 0,
    fixtures: state.fixtures,
    steps: state.steps,
  };
}

function parseSimLet(
  body: string,
  line: SourceLine,
  signature: Signature,
  bindings: Parameter[],
): SimulationItem {
  const match = /^let\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/.exec(body);
  const name = match?.[1];
  const rhs = match?.[2]?.trim();
  if (!name || !rhs) parseError(line, "Malformed simulation let binding.");
  if (name === "result") {
    parseError(line, "Simulation let binding cannot use reserved name result.");
  }
  if (bindings.some((binding) => binding.name === name)) {
    parseError(line, `Duplicate simulation let binding ${name}.`);
  }
  const prefix = signature.name + "(";
  if (!rhs.startsWith(prefix) || !rhs.endsWith(")")) {
    parseError(
      line,
      "Simulation let binding must invoke the exported function.",
    );
  }
  const args = scenarioArguments(rhs.slice(prefix.length, -1), line, signature);
  bindings.push({ name, type: signature.returns });
  return { kind: "let", line: line.line, name, args };
}

export function parseSimulation(
  lines: SourceLine[],
  heading: SourceLine,
  signature: Signature,
): Simulation {
  const { seeds, start } = simulationBounds(heading);
  const fixtures: Fixture[] = [];
  const items: SimulationItem[] = [];
  const bindings: Parameter[] = [];
  let timestamp: number | undefined;
  let properties = 0;
  const method = new RegExp(
    "^" + signature.name + "\\(((?:" + quotedText + "|[^\"'()])*)\\)(.*)$",
  );
  for (const line of lines) {
    const [directive, body, end, ...extra] = line.text.split(TICK);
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
        items.push(parseSimLet(trimmed, line, signature, bindings));
        continue;
      }
      properties++;
      const [, address, comparison] = method.exec(trimmed) ?? [];
      if (address !== undefined && comparison) {
        items.push({
          kind: "property",
          line: line.line,
          args: scenarioArguments(address, line, signature),
          condition: parseCondition(
            "result" + comparison,
            bindings,
            true,
            line.line,
            undefined,
            true,
          ),
        });
      } else if (bindings.length) {
        items.push({
          kind: "property",
          line: line.line,
          condition: parseCondition(
            trimmed,
            bindings,
            false,
            line.line,
            undefined,
            true,
          ),
        });
      } else {
        parseError(
          line,
          "Expected a simulation property beginning with the exported call.",
        );
      }
    } else {
      parseError(line, "Expected simulation setup followed by properties.");
    }
  }
  if (!properties) {
    return parseError(heading, "Simulation needs a property.");
  }
  return {
    line: heading.line,
    start,
    seeds,
    clock: timestamp ?? 0,
    fixtures,
    items,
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
