import {
  checkExamples,
  equals,
  exampleRunner,
  executeRunner,
  prepareRunner,
} from "./examples.ts";
import { domain } from "./domain.ts";
import type { Unit } from "./graph.ts";
import {
  type Diagnostic,
  type Example,
  type Machine,
  type Value,
  VerificationError,
} from "./model.ts";

function assertCoverage(
  machine: Machine,
  states: readonly string[],
  events: readonly string[],
): void {
  const seenStates = new Set(
    machine.transitions.flatMap(({ from, to }) => [from, to]),
  );
  const seenEvents = new Set(machine.transitions.map(({ event }) => event));
  if (machine.initial) seenStates.add(machine.initial);
  for (const terminal of machine.terminal) seenStates.add(terminal);
  const matches = (seen: Set<string>, declared: readonly string[]) =>
    seen.size === declared.length && declared.every((name) => seen.has(name));
  if (!matches(seenStates, states) || !matches(seenEvents, events)) {
    throw new VerificationError(
      "scenario",
      "Diagram states and events must match the declared unions.",
      machine.line,
    );
  }
  if (
    machine.terminal.some((state) =>
      machine.transitions.some(({ from }) => from === state)
    )
  ) {
    throw new VerificationError(
      "scenario",
      "Terminal states cannot have outgoing transitions.",
      machine.line,
    );
  }
  if (machine.initial) {
    const reachable = new Set([machine.initial]);
    for (const state of reachable) {
      for (const { from, to } of machine.transitions) {
        if (from === state) reachable.add(to);
      }
    }
    if (reachable.size !== states.length) {
      throw new VerificationError(
        "scenario",
        "Every state must be reachable from the initial state.",
        machine.line,
      );
    }
  }
}

export function machineExamples(unit: Unit): Example[] {
  const machine = unit.spec.machine;
  if (!machine) return [];
  const [state, event] = unit.spec.signature.parameters;
  if (
    !state || !event || unit.spec.signature.parameters.length !== 2 ||
    unit.spec.given.length
  ) {
    throw new VerificationError(
      "check",
      "State machines require two finite parameters and no Given restriction.",
      machine.line,
    );
  }
  const states = domain(state.type, unit.module.aliases);
  const events = domain(event.type, unit.module.aliases);
  if (
    typeof states === "string" || typeof events === "string" ||
    !machine.accepted && states.includes(machine.rejected ?? "rejected")
  ) {
    throw new VerificationError(
      "check",
      "Use finite state and event unions with a separate rejected result.",
      machine.line,
    );
  }
  if (states.length * events.length > 512) {
    throw new VerificationError(
      "scenario",
      "State machines are limited to 512 state/event pairs.",
      machine.line,
    );
  }
  assertCoverage(machine, states, events);
  const transitions = new Map(
    machine.transitions.map((
      edge,
    ) => [JSON.stringify([edge.from, edge.event]), edge]),
  );
  const rejected = machine.rejected ??
    (machine.accepted ? "Rejected" : "rejected");
  if (machine.accepted === rejected) {
    throw new VerificationError(
      "scenario",
      "Accepted and rejected variants must be distinct.",
      machine.line,
    );
  }
  return states.flatMap((state) =>
    events.map((event) => {
      const edge = transitions.get(JSON.stringify([state, event]));
      return {
        args: [state, event],
        expected: transitionResult(machine.accepted, edge?.to, rejected),
        line: edge?.line ?? machine.line,
      };
    })
  );
}

function transitionResult(
  accepted: string | undefined,
  destination: string | undefined,
  rejected: string,
): Value {
  if (!accepted) return destination ?? rejected;
  return destination
    ? { kind: accepted, state: destination }
    : { kind: rejected };
}

function isPlainRecord(
  value: Value,
): value is Readonly<Record<string, import("./model.ts").Scalar>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function machineMatches(actual: Value, expected: Value): boolean {
  if (!isPlainRecord(expected)) {
    return equals(actual, expected);
  }
  if (!isPlainRecord(actual) || actual.kind !== expected.kind) return false;
  return !Object.hasOwn(expected, "state") || actual.state === expected.state;
}

export async function checkMachineTerminal(
  temp: string,
  index: number,
  unit: Unit,
): Promise<Diagnostic | undefined> {
  const machine = unit.spec.machine;
  if (!machine?.terminalCheck) return;
  const terminal = unit.document.functions.find(({ signature }) =>
    signature.name === machine.terminalCheck
  );
  const state = unit.spec.signature.parameters[0];
  const signature = terminal?.signature;
  if (
    !state || !terminal || !signature || terminal.given.length ||
    signature.parameters.length !== 1 ||
    signature.parameters[0]?.type !== state.type ||
    signature.returns !== "boolean"
  ) {
    throw new VerificationError(
      "scenario",
      "Terminal check must be a declared unrestricted function from state to bool.",
      machine.line,
    );
  }
  const states = domain(state.type, unit.module.aliases);
  if (typeof states === "string") {
    throw new VerificationError(
      "scenario",
      "Expected finite states.",
      machine.line,
    );
  }
  const examples = states.map((value) => ({
    line: machine.line,
    args: [value],
    expected: machine.terminal.includes(value),
  }));
  const runner = await prepareRunner(
    temp,
    `terminal-${index}`,
    exampleRunner(signature.name, unit.runnerModule, examples),
  );
  return checkExamples(
    terminal,
    examples,
    await executeRunner<Value[]>(temp, runner),
    "fsm",
  ).failure;
}
