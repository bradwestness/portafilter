import { domain } from "./domain.ts";
import type { Unit } from "./graph.ts";
import { type Example, type Machine, VerificationError } from "./model.ts";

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
    states.includes("rejected")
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
  return states.flatMap((state) =>
    events.map((event) => {
      const edge = transitions.get(JSON.stringify([state, event]));
      return {
        args: [state, event],
        expected: edge?.to ?? "rejected",
        line: edge?.line ?? machine.line,
      };
    })
  );
}
