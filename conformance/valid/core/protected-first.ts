import { first } from "./bytes.ts";

const firstOrZero = (data: Uint8Array): bigint => {
  if (BigInt(data.length) > 0n) return first(data);
  return 0n;
};

export { firstOrZero };
