type State = "Open" | "Closed";
type Event = "Close";
type Transition =
  | { kind: "Applied"; state: State }
  | { kind: "Rejected"; reason: string };

export function transition(state: State, event: Event): Transition {
  if (state === "Open" && event === "Close") {
    return { kind: "Applied", state: "Closed" };
  }
  return { kind: "Rejected", reason: "terminal" };
}
