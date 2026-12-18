import { policy } from "./policy.js";

function classify(code: number, enabled: boolean): string {
  return policy(code, enabled);
}

export function gate(code: number, enabled: boolean): string {
  return classify(code, enabled);
}
