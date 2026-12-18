type State = "Open" | "Closed";
type Event = "Close";
type Decision = State | "Rejected";

export function step(state: State, event: Event): Decision {
  if (state === "Open" && event === "Close") return "Closed";
  return "Rejected";
}

export function isTerminal(state: State): boolean {
  if (state === "Closed") return true;
  return false;
}
