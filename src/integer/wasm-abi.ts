import { VerificationError } from "../model.ts";

export interface WasmSignature {
  params: number[];
  returns: number[];
}

function failure(message: string): never {
  throw new VerificationError("dependencies", message);
}

class Reader {
  #offset = 0;
  constructor(readonly bytes: Uint8Array) {}

  get more(): boolean {
    return this.#offset < this.bytes.length;
  }

  byte(): number {
    const value = this.bytes[this.#offset++];
    if (value === undefined) return failure("Truncated WebAssembly section.");
    return value;
  }

  uint(): number {
    let value = 0;
    for (let index = 0; index < 5; index++) {
      const next = this.byte();
      value += (next & 127) * 128 ** index;
      if (next < 128) return value;
    }
    return failure("Invalid WebAssembly unsigned integer.");
  }

  take(length: number): Uint8Array {
    const end = this.#offset + length;
    if (end > this.bytes.length) {
      return failure("Truncated WebAssembly section.");
    }
    const bytes = this.bytes.subarray(this.#offset, end);
    this.#offset = end;
    return bytes;
  }

  vector<T>(entry: () => T): T[] {
    const count = this.uint();
    if (count > this.bytes.length) {
      return failure("Invalid WebAssembly vector length.");
    }
    return Array.from({ length: count }, entry);
  }

  string(): string {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      this.take(this.uint()),
    );
  }
}

export function wasmExports(
  bytes: Uint8Array<ArrayBuffer>,
): Map<string, WasmSignature> {
  if (!WebAssembly.validate(bytes)) {
    return failure("Invalid WebAssembly artifact.");
  }
  const reader = new Reader(bytes.subarray(8));
  let types: WasmSignature[] = [];
  let functions: number[] = [];
  let exports: { name: string; kind: number; index: number }[] = [];
  while (reader.more) {
    const id = reader.byte();
    const section = new Reader(reader.take(reader.uint()));
    switch (id) {
      case 1:
        types = section.vector(() => {
          if (section.byte() !== 0x60) {
            return failure("Unsupported WebAssembly type form.");
          }
          return {
            params: [...section.take(section.uint())],
            returns: [...section.take(section.uint())],
          };
        });
        break;
      case 2:
        if (section.uint() !== 0) {
          return failure("A linked WebAssembly artifact must be import-free.");
        }
        break;
      case 3:
        functions = section.vector(() => section.uint());
        break;
      case 7:
        exports = section.vector(() => ({
          name: section.string(),
          kind: section.byte(),
          index: section.uint(),
        }));
        break;
    }
  }
  return new Map(
    exports.filter(({ kind }) => kind === 0).map(({ name, index }) => {
      const type = functions[index];
      const signature = type === undefined ? undefined : types[type];
      if (!signature) {
        return failure(`Unknown WebAssembly export type for ${name}.`);
      }
      return [name, signature];
    }),
  );
}
