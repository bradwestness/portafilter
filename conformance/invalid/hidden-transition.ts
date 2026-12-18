type State = "idle" | "ready";
type Event = "start";
type Next = State | "rejected";

export function step(state: State, event: Event): Next {
  if (state === "idle") return "ready";
  if (event === "start") return "idle";
  return "rejected";
}
