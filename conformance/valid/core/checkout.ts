// The interface is bound in the specification before the snapshot is linked.
import { discount } from "./discount-policy.ts";

export function quote(eligible: boolean): boolean {
  return discount(eligible);
}
