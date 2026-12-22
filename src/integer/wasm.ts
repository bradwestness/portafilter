import type { VerifiedForeign } from "../attestations.ts";
import { matchesDigest } from "../blake3.ts";
import { type Spec, VerificationError } from "../model.ts";
import { parseSpec } from "../spec.ts";
import { modulePaths, regularPath } from "../workspace.ts";
import type { Expression } from "./expression.ts";
import type { IntegerUnit } from "./graph.ts";
import { wasmExports, type WasmSignature } from "./wasm-abi.ts";

function failure(message: string): never {
  throw new VerificationError("dependencies", message);
}

function nativeType(type: string): number {
  if (type === "i64") return 0x7e;
  if (type === "i32" || type === "boolean") return 0x7f;
  return failure(`Unsupported WebAssembly ABI type ${type}.`);
}

function verifySignature(spec: Spec, actual: WasmSignature | undefined): void {
  const name = spec.signature.name;
  const params = spec.signature.parameters.map(({ type }) => nativeType(type));
  const returns = nativeType(spec.signature.returns);
  if (
    !actual || actual.returns.length !== 1 || returns !== actual.returns[0] ||
    actual.params.length !== params.length ||
    params.some((type, index) => type !== actual.params[index])
  ) {
    failure(`WebAssembly ABI signature does not match ${name}.`);
  }
}

function definition(spec: Spec): Expression {
  for (const { when, condition } of spec.integers?.ensures ?? []) {
    if (
      !when && condition.kind === "binary" && condition.operator === "==" &&
      condition.left.kind === "name" && condition.left.name === "result"
    ) {
      return condition.right;
    }
  }
  return failure(
    `WebAssembly link requires an unconditional result equality for ${spec.signature.name}.`,
  );
}

function adapter(spec: Spec): string {
  const { name, parameters, returns } = spec.signature;
  const native = (type: string) => type === "i64" ? "bigint" : "number";
  const host = (type: string) => type === "boolean" ? "boolean" : "bigint";
  const args = parameters.map(({ type }, index) => `p${index}: ${host(type)}`)
    .join(", ");
  const wasmArgs = parameters.map(({ type }, index) =>
    `p${index}: ${native(type)}`
  ).join(", ");
  const passed = parameters.map(({ type }, index) => {
    const name = `p${index}`;
    return type === "boolean"
      ? `(${name} ? 1 : 0)`
      : type === "i32"
      ? `Number(${name})`
      : name;
  }).join(", ");
  const returned = returns === "boolean"
    ? 'if (value !== 0 && value !== 1) throw new Error("Invalid WebAssembly boolean result."); return value === 1;'
    : returns === "i32"
    ? "return BigInt(value);"
    : "return value;";
  return [
    `export function ${name}(${args}): ${host(returns)} {`,
    `  const foreign = new WebAssembly.Instance(binary).exports[${
      JSON.stringify(name)
    }] as (${wasmArgs}) => ${native(returns)};`,
    `  const value = foreign(${passed});`,
    `  ${returned}`,
    "}",
  ].join("\n");
}

async function attestedArtifact(
  dependency: VerifiedForeign,
): Promise<Uint8Array<ArrayBuffer>> {
  const artifact = modulePaths(dependency.path).artifact;
  if (
    !dependency.profile.startsWith("verifiedmark-wasm/") ||
    !dependency.artifact ||
    !artifact.endsWith(".wasm") || !await regularPath(artifact)
  ) {
    return failure(
      "Expected a regular attested .wasm artifact with verifiedmark-report/0.3+ evidence.artifact.",
    );
  }
  const bytes = await Deno.readFile(artifact);
  const relative = dependency.relative.slice(0, -".v.md".length);
  if (!await matchesDigest(bytes, dependency.artifact.digest)) {
    return failure(`Trusted artifact digest does not match ${relative}.`);
  }
  return bytes;
}

export async function loadWasm(
  dependency: VerifiedForeign,
  temp: string,
  folder: string,
): Promise<IntegerUnit[]> {
  if (!dependency.explicitOverflow) {
    return failure(
      "A linked WebAssembly spec requires an explicit Overflow mode.",
    );
  }
  const bytes = await attestedArtifact(dependency);
  const exported = wasmExports(bytes);
  const document = parseSpec(dependency.markdown, undefined, undefined, true);
  const { path } = dependency;
  const basename = modulePaths(path).basename.replace(/\.wasm$/, ".ts");
  const runnerModule = folder + "/" + basename;
  const locals = new Map<string, IntegerUnit>();
  for (const spec of document.functions) {
    if (spec.permissions.length) {
      return failure("Linked WebAssembly functions require pure permissions.");
    }
    verifySignature(spec, exported.get(spec.signature.name));
    const fn = { signature: spec.signature, body: definition(spec) };
    locals.set(fn.signature.name, {
      path,
      identity: path,
      basename,
      runnerModule,
      document,
      spec,
      fn,
      records: {},
      mutableRecords: {},
      constraints: new Map(),
      locals,
      dependencies: new Map(),
      attestedDependencies: dependency.dependencies,
      overlays: [],
      bindingProofs: [],
      attested: true,
    });
  }
  await Deno.mkdir(`${temp}/modules/${folder}`);
  const source = [
    `const binary = new WebAssembly.Module(new Uint8Array(${
      JSON.stringify([...bytes])
    }));`,
    ...document.functions.map(adapter),
  ].join("\n");
  await Deno.writeTextFile(`${temp}/modules/${runnerModule}`, source);
  return [...locals.values()];
}
