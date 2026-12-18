export type RetryDecision =
  | { kind: "retry"; reason: "rate-limit" | "unavailable" }
  | { kind: "stop" };

export function retryDecision(status: number): RetryDecision {
  if (status === 429) return { kind: "retry", reason: "rate-limit" };
  if (status === 503) return { kind: "retry", reason: "unavailable" };
  return { kind: "stop" };
}
