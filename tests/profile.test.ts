import { verify } from "../mod.ts";

function equal(actual: unknown, expected: unknown): void {
  const got = JSON.stringify(actual);
  if (got !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${got}`);
  }
}

Deno.test("the draft profile verifies a closed graph with checked JavaScript", async () => {
  const report = await verify(["conformance/valid/gate.ts.v.md"]);
  equal(report.diagnostics, []);
  equal(report.summary, {
    specs_checked: 2,
    proofs_proved: 4,
    examples_checked: 2,
    stub_checks: { count: 2, total: 2 },
  });
});

Deno.test("an omitted transition cannot be an undocumented backdoor", async () => {
  const report = await verify([
    "conformance/invalid/hidden-transition.ts.v.md",
  ]);
  equal(report.stage, "scenario");
  equal(report.diagnostics.at(0)?.witness, {
    kind: "fsm",
    inputs: { state: "ready", event: "start" },
    actual: "idle",
    expected: "rejected",
  });
});

Deno.test("closed calls establish the imported precondition for every reachable input", async () => {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-precondition-" });
  try {
    const gate = await Deno.readTextFile("conformance/valid/gate.ts.v.md");
    const policy = await Deno.readTextFile("conformance/valid/policy.js.v.md");
    await Promise.all([
      Deno.writeTextFile(`${dir}/gate.ts.v.md`, gate),
      Deno.copyFile("conformance/valid/gate.ts", `${dir}/gate.ts`),
      Deno.copyFile("conformance/valid/policy.js", `${dir}/policy.js`),
      Deno.writeTextFile(
        `${dir}/policy.js.v.md`,
        policy.replace(
          "- When ",
          "- Given " + String.fromCharCode(96) + "code == 503" +
            String.fromCharCode(96) + "\n- When ",
        ).replace(/^\| 503.*false.*$/m, ""),
      ),
    ]);
    const report = await verify([`${dir}/gate.ts.v.md`]);
    equal(report.stage, "proof");
    if (
      !report.diagnostics.at(0)?.message.includes("input contract for policy")
    ) {
      throw new Error(JSON.stringify(report));
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("scenarios bind a fresh deterministic GET and clock", async () => {
  const path = "examples/hacker-news/read-response.ts.v.md";
  const report = await verify([path]);
  equal(report.diagnostics, []);
  equal(report.extensions.scenarios_checked, 1);

  const dir = await Deno.makeTempDir({ prefix: "portafilter-scenario-" });
  try {
    const spec = (await Deno.readTextFile(path)).replaceAll(
      'GET "https://news.test/feed" ->',
      'GET "https://news.test/other" ->',
    );
    await Deno.writeTextFile(`${dir}/read-response.ts.v.md`, spec);
    await Deno.copyFile(
      "examples/hacker-news/read-response.ts",
      `${dir}/read-response.ts`,
    );
    const failed = await verify([`${dir}/read-response.ts.v.md`]);
    equal(failed.stage, "scenario");
    if (!failed.diagnostics.at(0)?.message.includes("Unexpected GET")) {
      throw new Error(JSON.stringify(failed));
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a frozen syntax fixture requires a paired executable artifact", async () => {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-core-" });
  try {
    const path = `${dir}/bitwise.ts.v.md`;
    await Deno.copyFile(
      "conformance/core-0.2.0/conformance/valid/07_bitwise_contracts.v.md",
      path,
    );
    const report = await verify([path]);
    equal(report.passed, false);
    equal(report.stage, "dependencies");
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("ordered comparisons include NaN in the proved domain and preserve its witness", async () => {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-nan-" });
  const tick = String.fromCharCode(96);
  try {
    const path = `${dir}/identity.ts.v.md`;
    await Deno.writeTextFile(
      path,
      [
        "# identity",
        "",
        "## Permissions",
        `- Only: ${tick}pure${tick}`,
        "",
        "## Behavior",
        `### ${tick}identity(value: number) -> number${tick}`,
        `- Returns ${tick}value >= 0 or value < 0${tick}`,
      ].join("\n"),
    );
    await Deno.writeTextFile(
      `${dir}/identity.ts`,
      "export function identity(value: number): number { return value; }\n",
    );
    const report = await verify([path]);
    equal(report.stage, "proof");
    equal(report.diagnostics.at(0)?.witness, {
      kind: "smt",
      inputs: { value: { number: "NaN" } },
      actual: { number: "NaN" },
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("a declared negative specimen passes only at the matching failure gate", async () => {
  const report = await verify(["conformance/valid/counterexample.ts.v.md"]);
  equal(report.passed, true);
  equal(report.extensions.expected_failures, 1);
});

Deno.test("topology edges must agree with the actual import and its effective capabilities", async () => {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-topology-" });
  try {
    for (const name of ["gate.ts", "policy.js", "policy.js.v.md"]) {
      await Deno.copyFile(`conformance/valid/${name}`, `${dir}/${name}`);
    }
    const source = await Deno.readTextFile("conformance/valid/gate.ts.v.md");
    const path = `${dir}/gate.ts.v.md`;
    await Deno.writeTextFile(
      path,
      source.replace("gate -->|pure| policy", "gate -->|alloc| policy"),
    );
    const report = await verify([path]);
    equal(report.stage, "dependencies");
    if (!report.diagnostics.at(0)?.message.includes("Topology edge")) {
      throw new Error(JSON.stringify(report));
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("nested manifests cannot widen an inherited permission ceiling", async () => {
  const dir = await Deno.makeTempDir({ prefix: "portafilter-ceiling-" });
  const tick = String.fromCharCode(96);
  try {
    await Deno.mkdir(`${dir}/nested`);
    await Deno.writeTextFile(
      `${dir}/_directory.ts.v.md`,
      `# root\n\n## Permissions\n- Only: ${tick}pure${tick}\n`,
    );
    await Deno.writeTextFile(
      `${dir}/nested/_directory.ts.v.md`,
      `# nested\n\n## Permissions\n- Only: ${tick}alloc${tick}\n`,
    );
    await Deno.copyFile(
      "conformance/valid/echo.ts.v.md",
      `${dir}/nested/echo.ts.v.md`,
    );
    await Deno.copyFile("conformance/valid/echo.ts", `${dir}/nested/echo.ts`);
    const report = await verify([`${dir}/nested/echo.ts.v.md`]);
    equal(report.stage, "parse");
    if (
      !report.diagnostics.at(0)?.message.includes(
        "exceed the inherited directory ceiling",
      )
    ) {
      throw new Error(JSON.stringify(report));
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("fuzzing exercises both range endpoints in a reproducible order", async () => {
  const report = await verify(["conformance/valid/number-range.ts.v.md"]);
  equal(report.diagnostics, []);
  equal(report.summary.fuzz_runs, 12);
});

Deno.test("native bool and unit tests run without becoming application exports", async () => {
  const report = await verify(["conformance/native"]);
  equal(report.diagnostics, []);
  equal(report.extensions.native_tests_checked, 2);
});
