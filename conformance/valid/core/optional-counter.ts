type Counter = { readonly count: bigint };

export const tryCounter = (count: bigint): Counter | null => {
  if (count < 1n || count > 100n) return null;
  return { count };
};
