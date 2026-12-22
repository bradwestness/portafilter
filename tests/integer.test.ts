import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  if (actual !== expected) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, received ${
        JSON.stringify(actual)
      }.`,
    );
  }
}

function contract(clause: string): string {
  return clause.replaceAll("@", String.fromCharCode(96));
}

async function fixture(
  mode: "checked" | "unbounded" | "bv",
  body: string,
  clauses: string[] = ["- Unchecked: @arithmetic safety test@"],
  language: "ts" | "js" = "ts",
) {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-integer-" });
  try {
    const spec = `${dir}/integer.${language}.v.md`;
    await Deno.writeTextFile(
      spec,
      [
        "# integer",
        "## Limits",
        "- Overflow: " + mode,
        "## Behavior",
        "### `calculate(value: i64) -> i64`",
        ...clauses.map(contract),
      ].join("\n"),
    );
    const declaration = language === "ts"
      ? "export function calculate(value: bigint): bigint"
      : "#!/usr/bin/env -S deno run\n" +
        "/** @param value {bigint} @returns {bigint} */\n" +
        "export function calculate(value)";
    await Deno.writeTextFile(
      `${dir}/integer.${language}`,
      `${declaration} {\n${body}\n}`,
    );
    return await verify([spec]);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

Deno.test("checked JavaScript BigInt contracts use the portable integer proof", async () => {
  const clauses = ["- Given @value == 7@", "- Returns @result == value@"];
  const correct = await fixture("checked", "return value;", clauses, "js");
  equal(correct.stage, "ok");
  const incorrect = await fixture("checked", "return 0n;", clauses, "js");
  equal(incorrect.stage, "proof");
  equal(incorrect.diagnostics[0]?.witness?.inputs.value, "7");
  const wrongType = await fixture("checked", "return true;", clauses, "js");
  equal(wrongType.stage, "check");
  equal(
    wrongType.diagnostics[0]?.message.includes("/integer.js:4:"),
    true,
  );
});

Deno.test("proves Core integer arithmetic and executes full-width BigInt examples", async () => {
  const report = await verify([
    "conformance/valid/core/refund.ts.v.md",
    "conformance/valid/core/bit-mask.ts.v.md",
  ]);
  equal(report.passed, true);
  equal(report.summary.proofs_proved, 5);
  equal(report.summary.examples_checked, 8);
  equal(report.summary.fuzz_runs, 8);
});

Deno.test("checked proof rejects an overflowing intermediate even if the final value fits", async () => {
  const report = await fixture("checked", "return (value + 1n) - 1n;");
  equal(report.stage, "proof");
  equal(report.diagnostics[0]?.witness?.inputs.value, "9223372036854775807");
});

Deno.test("checked proof rejects an overflowing branch guard", async () => {
  const report = await fixture(
    "checked",
    "if (value + 1n > value) return value; return 0n;",
  );
  equal(report.stage, "proof");
  equal(report.diagnostics[0]?.witness?.inputs.value, "9223372036854775807");
});

Deno.test("short-circuit guards restrict the arithmetic safety obligation", async () => {
  const report = await fixture(
    "checked",
    "if (value < 9223372036854775807n && value + 1n > value) return value; return 0n;",
    ["- When @value < 9223372036854775807@, returns @result == value@"],
  );
  equal(report.passed, true);
});

Deno.test("checked division and remainder both reject signed minimum with divisor -1", async () => {
  for (const operator of ["/", "%"]) {
    const report = await fixture("checked", `return value ${operator} -1n;`);
    equal(report.stage, "proof");
    equal(report.diagnostics[0]?.witness?.inputs.value, "-9223372036854775808");
  }
});

Deno.test("unbounded intermediates preserve BigInt signed division and remainder", async () => {
  const report = await fixture(
    "unbounded",
    "return (value + 9223372036854775807n) - 9223372036854775807n;",
    ["- Returns @result == value@"],
  );
  equal(report.passed, true);

  const division = await fixture(
    "unbounded",
    "return value / 3n;",
    ["- When @value == -5@, returns @result == -1@"],
  );
  equal(division.passed, true);
});

Deno.test("all modes reject evaluated division by zero independently of postconditions", async () => {
  for (const mode of ["checked", "unbounded", "bv"] as const) {
    const report = await fixture(mode, "return 1n / value;");
    equal(report.stage, "proof");
    equal(report.diagnostics[0]?.witness?.inputs.value, "0");
  }
});

Deno.test("bv source must actually wrap a raw BigInt overflow", async () => {
  const postcondition = ["- Returns @result == value + 1@"];
  const raw = await fixture("bv", "return value + 1n;", postcondition);
  equal(raw.stage, "proof");
  equal(raw.diagnostics[0]?.witness?.inputs.value, "9223372036854775807");
  const wrapped = await fixture(
    "bv",
    "return BigInt.asIntN(64, value + 1n);",
    postcondition,
  );
  equal(wrapped.passed, true);
});

Deno.test("integer witnesses preserve values above JavaScript's safe Number range", async () => {
  const report = await fixture("checked", "return value;", [
    "- When @value == 9007199254740993@, returns @result == 9007199254740992@",
  ]);
  equal(report.stage, "proof");
  equal(report.diagnostics[0]?.witness?.inputs.value, "9007199254740993");
  equal(report.diagnostics[0]?.witness?.actual, "9007199254740993");
});

Deno.test("lexical negative literals preserve overflow in surrounding unary operators", async () => {
  const report = await fixture(
    "checked",
    "return -(-(-9223372036854775808n));",
  );
  equal(report.stage, "proof");
  equal(
    report.diagnostics[0]?.message,
    "Integer operation overflows signed i64.",
  );
});

Deno.test("fuzz inputs are checked against Given before calling the implementation", async () => {
  const report = await fixture("checked", "return 1n / value;", [
    "- Given @value != 0@",
    "#### Fuzz (2 runs, @v@: int(0..=1))",
    "- @calculate(v) >= 0@",
  ]);
  equal(report.stage, "scenario");
  equal(report.diagnostics[0]?.witness?.seed, 0);
  equal(report.diagnostics[0]?.witness?.inputs.v, "0");
});

Deno.test("integer arithmetic cannot silently skip a simulation block", async () => {
  const report = await fixture("checked", "return value;", [
    "#### Simulate (2 seeds)",
    "- @false@",
  ]);
  equal(report.stage, "parse");
});

Deno.test("record invariants constrain inputs and reject a broken return", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-record-" });
  try {
    const path = `${root}/counter.ts.v.md`;
    const source = `${root}/counter.ts`;
    await Deno.copyFile("conformance/valid/core/counter.ts.v.md", path);
    await Deno.copyFile("conformance/valid/core/counter.ts", source);
    const passing = await verify([path]);
    equal(passing.passed, true);
    equal(passing.summary.examples_checked, 2);
    const artifact = await Deno.readTextFile(source);
    await Deno.writeTextFile(
      source,
      artifact.replace("value: 1000n", "value: -1n"),
    );
    const failed = await verify([path]);
    equal(failed.stage, "proof");
    equal(
      failed.diagnostics[0]?.message,
      "Z3 found an input that violates the Counter invariant.",
    );
    const actual = failed.diagnostics[0]?.witness?.actual;
    equal(
      actual !== null && typeof actual === "object" && "value" in actual
        ? actual.value
        : undefined,
      "-1",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("optional records prove payload invariants and reject a reachable empty unwrap", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-option-" });
  try {
    const path = `${root}/optional-counter.ts.v.md`;
    const source = `${root}/optional-counter.ts`;
    await Deno.copyFile(
      "conformance/valid/core/optional-counter.ts.v.md",
      path,
    );
    await Deno.copyFile("conformance/valid/core/optional-counter.ts", source);
    const markdown = await Deno.readTextFile(path);
    const artifact = await Deno.readTextFile(source);
    equal((await verify([path])).passed, true);

    await Deno.writeTextFile(
      source,
      artifact.replace("{ count }", "{ count: 0n }"),
    );
    const invariant = await verify([path]);
    equal(invariant.stage, "proof");
    equal(
      invariant.diagnostics[0]?.message,
      "Z3 found an input that violates the Counter invariant.",
    );
    const actual = invariant.diagnostics[0]?.witness?.actual;
    equal(
      actual && typeof actual === "object" && "count" in actual && actual.count,
      "0",
    );

    await Deno.writeTextFile(source, artifact);
    await Deno.writeTextFile(
      path,
      markdown.replace("result is None", "unwrap(result).count == 0"),
    );
    const unwrap = await verify([path]);
    equal(unwrap.stage, "proof");
    equal(
      unwrap.diagnostics[0]?.message,
      "Optional return can be absent when unwrapped.",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a portable byte caller proves the imported function precondition", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-byte-call-" });
  try {
    for (
      const name of [
        "bytes.ts.v.md",
        "bytes.ts",
        "bytes-input.bin",
        "protected-first.ts.v.md",
        "protected-first.ts",
      ]
    ) {
      await Deno.copyFile(`conformance/valid/core/${name}`, `${root}/${name}`);
    }
    const path = `${root}/protected-first.ts.v.md`;
    const source = `${root}/protected-first.ts`;
    const valid = await verify([path]);
    equal(valid.passed, true);
    equal(valid.summary.examples_checked, 10);
    const artifact = await Deno.readTextFile(source);
    await Deno.writeTextFile(
      source,
      artifact.replace(
        "if (BigInt(data.length) > 0n) return first(data);\n  return 0n;",
        "return first(data);",
      ),
    );
    const failure = await verify([path]);
    equal(failure.stage, "proof");
    equal(failure.diagnostics[0]?.witness?.inputs.data, "");
    equal(failure.diagnostics[0]?.spec, path);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("byte proofs preserve raw file bytes and reject an unchecked index", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-bytes-" });
  try {
    const path = `${root}/bytes.ts.v.md`;
    for (const name of ["bytes.ts.v.md", "bytes.ts", "bytes-input.bin"]) {
      await Deno.copyFile(`conformance/valid/core/${name}`, `${root}/${name}`);
    }
    const report = await verify([path]);
    equal(report.passed, true);
    equal(report.summary.examples_checked, 6);
    equal(report.summary.fuzz_runs, 6);
    const markdown = await Deno.readTextFile(path);
    await Deno.writeTextFile(
      path,
      markdown.replace("- Given `len(data) > 0`\n", ""),
    );
    const bad = await verify([path]);
    equal(bad.stage, "proof");
    equal(bad.diagnostics[0]?.message, "Byte index can be out of bounds.");
    equal(bad.diagnostics[0]?.witness?.inputs.data, "");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("portable byte and integer interfaces reject a stronger implementing precondition", async () => {
  const root = await Deno.makeTempDir({
    prefix: "portafilter-portable-interface-",
  });
  try {
    const core = `${root}/core`;
    await Deno.mkdir(core);
    await Deno.writeTextFile(`${root}/deno.json`, "{}");
    for (
      const name of ["gateway-policy.ts.v.md", "gateway.ts.v.md", "gateway.ts"]
    ) {
      await Deno.copyFile(`conformance/valid/core/${name}`, `${core}/${name}`);
    }
    const path = `${core}/gateway.ts.v.md`;
    equal((await verify([path])).passed, true);
    const markdown = await Deno.readTextFile(path);
    await Deno.writeTextFile(
      path,
      markdown.replace("- Returns", "- Given `cents > 1`\n- Returns"),
    );
    const bad = await verify([path]);
    equal(bad.stage, "proof");
    equal(bad.diagnostics[0]?.witness?.inputs.cents, "1");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("JavaScript byte identity does not prove content equality", async () => {
  const root = await Deno.makeTempDir({ prefix: "portafilter-byte-identity-" });
  try {
    const path = `${root}/identity.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# identity",
        "## Behavior",
        "### `equal(a: bytes, b: bytes) -> bool`",
        "- Returns `result == (a == b)`",
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${root}/identity.ts`,
      "export function equal(a: Uint8Array, b: Uint8Array): boolean { return a === b; }",
    );
    const report = await verify([path]);
    equal(report.stage, "proof");
    equal(
      report.diagnostics[0]?.message,
      "JavaScript byte sequence identity is outside the content model.",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("portable BigInt simulations execute multi-seed sweeps in TypeScript and JavaScript", async () => {
  for (const language of ["ts", "js"] as const) {
    const passing = await fixture(
      "checked",
      "return value;",
      [
        "#### Simulate (3 seeds, seed_start: 10)",
        '- Given @clock = "2026-01-01T00:00:00Z"@',
        "- @calculate(7) == 7@",
      ],
      language,
    );
    equal(passing.passed, true);
    equal(passing.summary.simulations_run, 3);

    const failing = await fixture(
      "checked",
      "return value;",
      [
        "#### Simulate (2 seeds, seed_start: 10)",
        "- @calculate(7) == 8@",
      ],
      language,
    );
    equal(failing.stage, "simulate");
    equal(failing.diagnostics[0]?.witness?.kind, "simulate");
    equal(failing.diagnostics[0]?.witness?.seed, 10);
    equal(failing.diagnostics[0]?.witness?.inputs.value, "7");
    equal(failing.diagnostics[0]?.witness?.actual, "7");
  }
});

Deno.test("portable BigInt simulations preserve 64-bit seeds and reject bad setup or Given violations", async () => {
  const wide = await fixture("checked", "return value;", [
    "#### Simulate (1 seed, seed_start: 9223372036854775807)",
    "- @calculate(7) == 8@",
  ]);
  equal(wide.stage, "simulate");
  equal(
    JSON.stringify(wide.diagnostics[0]?.witness).includes(
      '"seed":9223372036854775807',
    ),
    true,
  );

  const seedGiven = await fixture("checked", "return value;", [
    "#### Simulate (2 seeds, seed_start: 10)",
    "- Given @seed = 1@",
    "- @calculate(7) == 7@",
  ]);
  equal(seedGiven.stage, "parse");

  const givenViolation = await fixture("checked", "return value;", [
    "- Given @value > 0@",
    "#### Simulate (2 seeds, seed_start: 10)",
    "- @calculate(0) == 0@",
  ]);
  equal(givenViolation.stage, "simulate");
  equal(givenViolation.diagnostics[0]?.witness?.seed, 10);

  const missingCap = await fixture("checked", "return value;", [
    "#### Simulate (2 seeds, seed_start: 10)",
    '- Given @db["k"] = "v"@',
    "- @calculate(7) == 7@",
  ]);
  equal(missingCap.stage, "capabilities");
});
