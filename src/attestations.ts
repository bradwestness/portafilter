import {
  depFail,
  record,
  selectEvidence,
  SUPPORTED_EVIDENCE_REPORTS,
  validateArtifactBinding,
  validateCheckedInputs,
  validateEvidenceIdentity,
  validateEvidencePolicy,
} from "./attestation-evidence.ts";
import { matchesDigest } from "./blake3.ts";
import { parseCore } from "./core/document.ts";
import { importRule } from "./core/syntax.ts";
import { overflowMode } from "./limits.ts";
import type {
  ArtifactBinding,
  Capability,
  OverflowMode,
  SpecImport,
} from "./model.ts";
import { effectivePermissions } from "./permissions.ts";
import type { TopologyUnit } from "./topology.ts";
import {
  modulePaths,
  regularPath,
  resolveWorkspacePath,
  withinWorkspace,
} from "./workspace.ts";

export interface ForeignAttestation {
  /** Path to the foreign spec, resolved from the caller's working directory. */
  spec: string;
  /** Only supply reports obtained from a trusted foreign verifier or orchestrator. */
  report: unknown;
}

const REPORT_V02 = "verifiedmark-report/0.2";

const profiles: Readonly<Record<string, string>> = {
  rs: "verifiedmark-rust/",
  cs: "verifiedmark-dotnet/",
  wasm: "verifiedmark-wasm/",
  trn: "verifiedmark-wasm/",
  py: "verifiedmark-python/",
  go: "verifiedmark-go/",
};

const portable = new Set([
  "bool",
  "i32",
  "i64",
  "int",
  "f64",
  "bytes",
  "string",
  "unit",
]);

interface ReceiptContext {
  root: string;
  reports: ReadonlyMap<string, unknown>;
  active: Set<string>;
}

export interface VerifiedForeign extends TopologyUnit {
  permissions: Capability[];
  profile: string;
  relative: string;
  markdown: string;
  explicitOverflow: boolean;
  artifact?: ArtifactBinding;
}

export function readAttestations(value: unknown): ForeignAttestation[] {
  if (!Array.isArray(value)) {
    depFail("Expected an array of trusted foreign attestations.");
  }
  return value.map((entry: unknown) => {
    const item = record(entry);
    if (
      typeof item?.spec !== "string" || !item.spec ||
      !Object.hasOwn(item, "report")
    ) {
      depFail("A trusted foreign attestation needs a spec path and a report.");
    }
    return { spec: item.spec, report: item.report };
  });
}

export async function indexAttestations(
  attestations: readonly ForeignAttestation[],
): Promise<Map<string, unknown>> {
  const reports = new Map<string, unknown>();
  for (const entry of attestations) {
    const path = await Deno.realPath(entry.spec).catch(() => entry.spec);
    if (reports.has(path)) {
      depFail(`Duplicate trusted attestation for ${path}.`);
    }
    reports.set(path, entry.report);
  }
  return reports;
}

function expectedProfile(path: string): string {
  const extension = /\.([a-z]+)\.v\.md$/.exec(path)?.[1] ?? "";
  const profile = Object.hasOwn(profiles, extension)
    ? profiles[extension]
    : undefined;
  if (!profile) depFail(`No supported VerifiedMark profile for ${path}.`);
  return profile;
}

function passingReport(value: unknown, allowV02 = false): boolean {
  const report = record(value);
  if (!report) return false;
  const ver = report.schema_version;
  const validVersion = (typeof ver === "string" &&
    SUPPORTED_EVIDENCE_REPORTS.has(ver)) ||
    (allowV02 && ver === REPORT_V02);
  const validStage = report.stage === undefined || report.stage === "ok";
  const validTool = report.tool === undefined || (
    typeof record(report.tool)?.name === "string" &&
    typeof record(report.tool)?.version === "string"
  );
  const validDiags = Array.isArray(report.diagnostics) &&
    report.diagnostics.every((item: unknown) => {
      const level = record(item)?.severity;
      return level === "warning";
    });
  const validChildren = report.reports === undefined || (
    Array.isArray(report.reports) &&
    report.reports.every((child) => passingReport(child, true))
  );
  return validVersion && report.passed === true && validStage && validTool &&
    validDiags && validChildren;
}

async function resolveReceipt(
  path: string,
  entry: SpecImport,
  context: ReceiptContext,
): Promise<unknown> {
  const provided = context.reports.get(path);
  if (provided !== undefined) return provided;
  const sidecar = `${path}.verified.json`;
  if (withinWorkspace(sidecar, context.root) && await regularPath(sidecar)) {
    try {
      return JSON.parse(await Deno.readTextFile(sidecar));
    } catch {
      depFail(`Invalid attestation sidecar JSON at ${sidecar}.`, entry.line);
    }
  }
  depFail(
    `Foreign profile import requires a supported verified ABI: ${entry.path}.`,
    entry.line,
  );
}

async function bytesOf(path: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!await regularPath(path)) {
    depFail(`Expected a regular foreign specification at ${path}.`);
  }
  return await Deno.readFile(path);
}

function parseForeign(bytes: Uint8Array): ReturnType<typeof parseCore> {
  try {
    return parseCore(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    depFail(
      `Invalid foreign specification. ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

export async function verifyForeignDependency(
  path: string,
  entry: SpecImport,
  ceiling: readonly Capability[],
  limits: OverflowMode,
  context: ReceiptContext,
): Promise<VerifiedForeign> {
  if (context.active.has(path)) {
    depFail(`Cyclic foreign import at ${path}.`, entry.line);
  }
  const receipt = await resolveReceipt(path, entry, context);
  const bytes = await bytesOf(path);
  const relative = path.slice(
    context.root.endsWith("/") ? context.root.length : context.root.length + 1,
  );
  const profilePrefix = expectedProfile(path);
  const report = record(receipt);
  if (!passingReport(report)) {
    depFail(`Missing or failing trusted verification report for ${relative}.`);
  }
  const { owner, entry: ev } = selectEvidence(report!, relative, profilePrefix);
  const evProfile = validateEvidenceIdentity(
    ev,
    owner,
    relative,
    profilePrefix,
  );
  if (!await matchesDigest(bytes, ev.spec_digest)) {
    depFail(`Trusted report spec_digest does not match ${relative}.`);
  }
  const ownerDigests = record(owner.digests);
  if (
    ownerDigests && Object.hasOwn(ownerDigests, relative) &&
    !await matchesDigest(bytes, ownerDigests[relative])
  ) {
    depFail(`Trusted report digest does not match ${relative}.`);
  }

  const spec = parseForeign(bytes);
  if (
    !spec.sections.includes("Behavior") || !spec.functions.length ||
    spec.functions.some((fn) =>
      ![fn.returns, ...fn.parameterTypes].every((type) => portable.has(type))
    )
  ) {
    depFail(
      `Foreign specification ${relative} requires a portable Behavior signature.`,
    );
  }

  const declared = spec.blocks.find(({ kind }) => kind === "Permissions");
  if (!declared?.content.some(({ text }) => text.startsWith("- Only: "))) {
    depFail(
      `Foreign specification ${relative} requires an explicit Only capability ceiling.`,
    );
  }
  const capabilities = effectivePermissions(declared.content);
  if (
    capabilities.some((capability) =>
      !ceiling.includes(capability) ||
      entry.allow && !entry.allow.includes(capability)
    )
  ) {
    depFail(`Foreign import ${relative} widens permissions.`);
  }
  const overflow = spec.blocks.find(({ kind }) => kind === "Limits")
    ?.content.find(({ text }) => text.startsWith("- Overflow: "))?.text;
  const specOverflow = overflow !== undefined
    ? overflowMode(overflow)
    : undefined;
  const effectiveOverflow = validateEvidencePolicy(
    ev.effective_policy,
    relative,
    capabilities,
    ceiling,
    entry.allow,
    specOverflow,
    limits,
  );
  // Validate executable artifact digest before checked_inputs so artifact substitution
  // always reports an artifact digest mismatch even when source was edited to build it.
  const artifact = await validateArtifactBinding(
    ev.artifact,
    path,
    evProfile,
    context.root,
  );
  await validateCheckedInputs(ev.checked_inputs, relative, context.root);

  const dependencies = await verifyTransitive(
    path,
    spec,
    capabilities,
    effectiveOverflow,
    context,
  );
  return {
    path,
    basename: modulePaths(path).basename,
    dependencies,
    permissions: capabilities,
    profile: evProfile,
    relative,
    artifact,
    explicitOverflow: overflow !== undefined,
    markdown: new TextDecoder().decode(bytes),
  };
}

async function verifyTransitive(
  path: string,
  spec: ReturnType<typeof parseCore>,
  capabilities: Capability[],
  mode: OverflowMode,
  context: ReceiptContext,
): Promise<TopologyUnit["dependencies"]> {
  context.active.add(path);
  const dependencies = new Map<
    string,
    { unit: TopologyUnit; permissions: Capability[] }
  >();
  try {
    const directory = path.slice(0, path.lastIndexOf("/")) || "/";
    const entries = spec.blocks.find(({ kind }) =>
      kind === "Imports"
    )?.content ?? [];
    for (const line of entries) {
      const edge = importRule(line);
      const unit = await verifyForeignDependency(
        resolveWorkspacePath(directory, edge.path, context.root),
        edge,
        capabilities,
        mode,
        context,
      );
      dependencies.set(unit.path, { unit, permissions: unit.permissions });
    }
    return dependencies;
  } finally {
    context.active.delete(path);
  }
}
