export function first(data: Uint8Array): bigint {
  return BigInt(data[0]);
}

export function count(data: Uint8Array): bigint {
  return BigInt(data.length);
}

export function echoBytes(data: Uint8Array): Uint8Array {
  return data;
}
