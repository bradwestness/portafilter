export type Phase = "idle" | "loading" | "ready" | "error";
export type Event = "refresh" | "loaded" | "failed";
export type Transition = Phase | "rejected";

export function feedPhase(phase: Phase, event: Event): Transition {
  if (event === "refresh") return "loading";
  if (phase === "loading" && event === "loaded") return "ready";
  if (phase === "loading" && event === "failed") return "error";
  return "rejected";
}
