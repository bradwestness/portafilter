import { verify } from "../mod.ts";
import { parseSpec } from "../src/spec.ts";
import { VerificationError } from "../src/model.ts";
import { retryDecision } from "../examples/retry/retry.ts";

const exampleSpec = "examples/retry/retry.ts.v.md";
const exampleSource = "examples/retry/retry.ts";

function equal(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

async function fixture(
  apply: (spec: string, source: string) => { spec: string; source: string },
): ReturnType<typeof verify> {
  const temp = await Deno.makeTempDir({ prefix: "portafilter-test-" });
  try {
    const [spec, source] = await Promise.all([
      Deno.readTextFile(exampleSpec),
      Deno.readTextFile(exampleSource),
    ]);
    const changed = apply(spec, source);
    const path = `${temp}/retry.ts.v.md`;
    await Promise.all([
      Deno.writeTextFile(path, changed.spec),
      Deno.writeTextFile(`${temp}/retry.ts`, changed.source),
    ]);
    return await verify([path]);
  } finally {
    await Deno.remove(temp, { recursive: true });
  }
}

Deno.test("the CLI verifies a real paired module and its examples", async () => {
  const result = await new Deno.Command("deno", {
    args: [
      "run",
      "--allow-read",
      "--allow-write",
      "--allow-run=deno,z3",
      "cli.ts",
      "verify",
      "examples/retry",
      "--json",
    ],
    stdout: "piped",
    stderr: "piped",
  }).output();
  const output = JSON.parse(new TextDecoder().decode(result.stdout));
  equal(result.code, 0);
  equal(output.passed, true);
  equal(output.summary, {
    specs_checked: 1,
    proofs_proved: 3,
    examples_checked: 3,
  });
});

Deno.test("a changed decision is refuted with a concrete counterexample", async () => {
  const result = await fixture((spec, source) => ({
    spec,
    source: source.replace("=== 503", "=== 502"),
  }));
  equal(result.stage, "proof");
  equal(result.diagnostics.at(0)?.witness, {
    kind: "smt",
    inputs: { status: 503 },
    actual: { kind: "stop" },
  });
});

Deno.test("a fractional input identifies a proof failure outside the example table", async () => {
  const result = await fixture((spec, source) => ({
    spec,
    source: source.replace(
      '  return { kind: "stop" };',
      '  if (status === 0.25) return { kind: "retry", reason: "unavailable" };\n  return { kind: "stop" };',
    ),
  }));
  equal(result.stage, "proof");
  equal(result.diagnostics.at(0)?.witness?.inputs, { status: 0.25 });
});

Deno.test("the comparison domain includes JavaScript number edge cases", () => {
  for (const value of [NaN, Infinity, -Infinity, -0, 503.5]) {
    equal(retryDecision(value), { kind: "stop" });
  }
});

Deno.test("concrete examples check record values independently of key order", async () => {
  const result = await fixture((spec, source) => ({
    spec: spec.replace(
      '{ kind: "retry", reason: "rate-limit" }',
      '{ reason: "rate-limit", kind: "retry" }',
    ),
    source,
  }));
  equal(result.passed, true);
});

Deno.test("a wrong example is reported independently of proved contracts", async () => {
  const result = await fixture((spec, source) => ({
    spec: spec.replace(
      /(\| 404\s*\|) \{ kind: "stop" \}/,
      '$1 { kind: "retry", reason: "unavailable" }',
    ),
    source,
  }));
  equal(result.stage, "scenario");
  equal(result.summary.proofs_proved, 3);
  equal(result.diagnostics.at(0)?.witness?.actual, { kind: "stop" });
});

Deno.test("ambient calls and implicit coercion fall outside the profile", async () => {
  for (
    const change of [
      (source: string) =>
        source.replace("  if (status", "  console.log(status);\n  if (status"),
      (source: string) => source.replace("=== 429", "== 429"),
      (source: string) =>
        'type Imported = import("./anything.ts").T;\n' + source,
      (source: string) => "// @ts-nocheck\n" + source,
    ]
  ) {
    const result = await fixture((spec, source) => ({
      spec,
      source: change(source),
    }));
    equal(result.stage, "capabilities");
    equal(result.summary.proofs_proved, 0);
  }
});

Deno.test("pure modules cannot allocate record results", async () => {
  const result = await fixture((spec, source) => ({
    spec: spec.replace("alloc", "pure"),
    source,
  }));
  equal(result.stage, "capabilities");
});

Deno.test("TypeScript checks the paired export before claiming a proof", async () => {
  const result = await fixture((spec, source) => ({
    spec,
    source: source.replace(
      'return { kind: "stop" }',
      'return { kind: "unexpected" }',
    ),
  }));
  equal(result.stage, "check");
  equal(result.summary.proofs_proved, 0);
});

Deno.test("an unsatisfiable Given clause cannot make contracts pass vacuously", async () => {
  const result = await fixture((spec, source) => ({
    spec: spec.replace(
      "- When ",
      "- Given " + String.fromCharCode(96) + "false" + String.fromCharCode(96) +
        "\n- When ",
    ),
    source,
  }));
  equal(result.stage, "proof");
  equal(
    result.diagnostics.at(0)?.message,
    "Given clauses have no satisfying input.",
  );
});

Deno.test("an unsupported spec section fails parsing", async () => {
  const spec = await Deno.readTextFile(exampleSpec);
  try {
    parseSpec(spec.replace("## Behavior", "## Imports\n\n## Behavior"));
  } catch (error) {
    if (error instanceof VerificationError && error.stage === "parse") return;
    throw error;
  }
  throw new Error("Expected a parse failure.");
});
