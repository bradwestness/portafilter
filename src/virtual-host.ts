import type { Spec } from "./model.ts";
import { injectedHost } from "./host-clauses.ts";
import type { VirtualRun } from "./simulation.ts";

const types = [
  "type HttpFixture = { kind: 'response'; method: string; url: string; status: number; body: string | number[] } | { kind: 'timeout'; method: string; url: string };",
  "type Fixture = HttpFixture | { kind: 'store'; capability: 'db' | 'fs'; key: string; value: string | null };",
  "type Step = { kind: 'invoke'; args: (string | number | boolean)[] } | { kind: 'advance'; milliseconds: number } | { kind: 'assert' };",
  "const cases: { fixtures: Fixture[]; clock: number; seed: string; steps: Step[] }[] = ",
];

const virtualHostBody = `
  const queue: HttpFixture[] = [];
  const calls: { method: string; url: string; body?: number[] }[] = [];
  const state = { db: new Map<string, string>(), fs: new Map<string, string>() };
  const resources = { dbReads: 0, dbWrites: 0, fsReads: 0, fsWrites: 0, stdoutWrites: 0, rng: 0, clock: 0 };
  const steps = [];
  let value: unknown;
  let clock = scenario.clock;
  let stdout = "";
  let seed = BigInt(scenario.seed);
  for (const fixture of scenario.fixtures) {
    if (fixture.kind !== "store") queue.push(fixture);
    else if (fixture.value !== null) state[fixture.capability].set(fixture.key, fixture.value);
  }
  const request = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const normalized = new Request(input, init);
    const { url, method } = normalized;
    const body = normalized.body === null ? undefined : [...new Uint8Array(await normalized.arrayBuffer())];
    calls.push({ method, url, body });
    const index = queue.findIndex((fixture) => fixture.method === method && fixture.url === url);
    if (index < 0) throw new Error("Unexpected " + method + " " + url);
    const fixture = queue.splice(index, 1)[0];
    if (fixture.kind === "timeout") throw new DOMException("Virtual " + method + " timed out", "TimeoutError");
    const payload = typeof fixture.body === "string" ? fixture.body : new Uint8Array(fixture.body);
    const responseBody = method === "HEAD" || [204, 205, 304].includes(fixture.status) ? null : payload;
    return new Response(responseBody, { status: fixture.status });
  };
  const text = (value: unknown): string => {
    if (typeof value !== "string") throw new Error("Expected virtual host text.");
    return value;
  };
  const read = (domain: "db" | "fs", key: string): string | null => {
    resources[domain === "db" ? "dbReads" : "fsReads"]++;
    return state[domain].get(text(key)) ?? null;
  };
  const write = (domain: "db" | "fs", key: string, value: string | null): void => {
    resources[domain === "db" ? "dbWrites" : "fsWrites"]++;
    const store = state[domain];
    if (value === null) store.delete(text(key));
    else store.set(text(key), text(value));
  };
  const path = (value: string): string => {
    text(value);
    if (!value || value !== value.trim() || /[:\\\\]/.test(value) ||
        value.split("/").some((part) => !part || part === "." || part === "..") ||
        [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
      throw new Error("Virtual filesystem path must be confined and relative.");
    }
    return value;
  };
  const now = (): number => {
    resources.clock++;
    return clock;
  };
  const host = {
    dbGet: (key: string) => read("db", key),
    dbSet: (key: string, value: string) => write("db", key, text(value)),
    dbDelete: (key: string) => write("db", key, null),
    fsRead: (key: string) => read("fs", path(key)),
    fsWrite: (key: string, value: string) => write("fs", path(key), text(value)),
    fsDelete: (key: string) => write("fs", path(key), null),
    write: (value: string) => { resources.stdoutWrites++; stdout += text(value); },
    random: () => {
      resources.rng++;
      seed = BigInt.asUintN(64, seed * 6364136223846793005n + 1442695040888963407n);
      return Number(seed >> 11n) / 2 ** 53;
    },
    now,
    fetch: request,
  };
  const observed = () => ({
    value, stdout, clock, calls: [...calls], resources: { ...resources },
    storage: { db: Object.fromEntries(state.db), fs: Object.fromEntries(state.fs) },
  });
`;

const virtualHost = `
const results = [];
for (const scenario of cases) {${virtualHostBody}
  for (const step of scenario.steps) {
    try {
      if (step.kind === "advance") {
        clock += step.milliseconds;
        if (!Number.isSafeInteger(clock)) throw new Error("Virtual clock exceeds the safe integer range.");
      }
      if (step.kind === "invoke") {
        stdout = "";
        value = await invoke(step.args, host, request, now);
      }
      steps.push(observed());
    } catch (error) {
      steps.push({ ...observed(), error: String(error) });
      break;
    }
  }
  results.push(steps);
}
console.log(JSON.stringify(results));
`;

export function scenarioCode(
  spec: Spec,
  plans: VirtualRun[],
  modulePath = "./implementation.ts",
): string {
  const cases = plans.map(({ fixtures, steps, clock, seed }) => ({
    fixtures,
    clock,
    seed: String(seed),
    steps: steps.map((step) =>
      step.kind === "invoke"
        ? { kind: step.kind, args: step.args }
        : step.kind === "advance"
        ? { kind: step.kind, milliseconds: step.milliseconds }
        : { kind: "assert" }
    ),
  }));
  const dispatch = dispatchCode(spec);
  return `import { ${spec.signature.name} as runCase } from ${
    JSON.stringify(modulePath)
  };\n` +
    `const invoke = ${dispatch};\n` +
    types.join("\n") + JSON.stringify(cases) + ";\n" + virtualHost;
}

export interface SequenceRunSpec {
  seed: number;
  calls: {
    moduleIndex: number;
    name: string;
    host: boolean;
    args: (string | number | boolean)[];
  }[];
}

export function effectSequenceCode(
  modules: readonly string[],
  sequences: readonly SequenceRunSpec[],
): string {
  const imports = modules.map((file, index) =>
    `import * as m${index} from ${JSON.stringify("./modules/" + file)};`
  );
  const cases = sequences.map(({ seed, calls }) => ({
    fixtures: [],
    clock: 0,
    seed: String(seed),
    calls,
  }));
  return [
    ...imports,
    types[0],
    types[1],
    "const cases: { fixtures: Fixture[]; clock: number; seed: string; calls: { moduleIndex: number; name: string; host: boolean; args: (string | number | boolean)[] }[] }[] = " +
    JSON.stringify(cases) + ";",
    `const mods: Record<string, (...args: unknown[]) => unknown>[] = [${
      modules.map((_, i) =>
        `m${i} as unknown as Record<string, (...args: unknown[]) => unknown>`
      ).join(", ")
    }];`,
    "const results = [];",
    `for (const scenario of cases) {${virtualHostBody}`,
    "  for (const call of scenario.calls) {",
    "    try {",
    '      stdout = "";',
    "      const fn = mods[call.moduleIndex]?.[call.name];",
    '      if (typeof fn !== "function") throw new Error("Missing exported sequence function.");',
    "      value = call.host ? await fn(...call.args, host) : await fn(call.args[0], request, now);",
    "      steps.push(observed());",
    "    } catch (error) {",
    "      steps.push({ ...observed(), error: String(error) });",
    "      break;",
    "    }",
    "  }",
    "  results.push(steps);",
    "}",
    "console.log(JSON.stringify(results));",
  ].join("\n");
}

function dispatchCode(spec: Spec): string {
  if (!injectedHost(spec.signature)) {
    return `(values: unknown[], _host: unknown, fetch: Parameters<typeof runCase>[1], clock: Parameters<typeof runCase>[2]) => {
      const [value] = values;
      if (typeof value !== "string") throw new Error("Expected a virtual HTTP URL.");
      return runCase(value, fetch, clock);
    }`;
  }
  const parameters = spec.signature.parameters.slice(0, -1);
  const names = parameters.map((_, index) => `a${index}`);
  const checks = parameters.map(({ type }, index) =>
    `if (typeof ${names[index]} !== ${
      JSON.stringify(type)
    }) throw new Error("Invalid virtual host argument.");`
  );
  return `(values: unknown[], host: Parameters<typeof runCase>[${parameters.length}], _fetch: unknown, _clock: unknown) => {
    const [${names.join(", ")}] = values;
    ${checks.join("\n")}
    return runCase(${[...names, "host"].join(", ")});
  }`;
}
