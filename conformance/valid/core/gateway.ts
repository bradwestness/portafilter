export function charge(orderId: Uint8Array, cents: bigint): boolean {
  return BigInt(orderId.length) > 0n && cents > 0n;
}
