import { matchesDigest } from "./blake3.ts";
import { enforceOverflowCeiling } from "./limits.ts";
import {
  type ArtifactBinding,
  type Capability,
  type OverflowMode,
  VerificationError,
} from "./model.ts";
import { modulePaths, regularPath, resolveWorkspacePath } from "./workspace.ts";

export const SUPPORTED_CORES = new Set([
  "verifiedmark-core/0.5",
  "verifiedmark-core/0.4",
  "verifiedmark-core/0.3",
]);
export const SUPPORTED_EVIDENCE_REPORTS = new Set([
  "verifiedmark-report/0.5",
  "verifiedmark-report/0.4",
  "verifiedmark-report/0.3",
]);

const WASM_ABI = /^wasm-core(?:-[a-z0-9]+)*$/;
const overflowModes = new Set<string>(["unbounded", "checked", "bv"]);
const knownCaps = new Set<string>([
  "alloc",
  "async",
  "http",
  "clock",
  "io",
  "rng",
  "fs",
  "db",
  "net",
  "proc",
]);

export function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function depFail(message: string, line?: number): never {
  throw new VerificationError("dependencies", message, line);
}

function isSafeRelPath(value: string): boolean {
  return !!value && value === value.trim() && !value.startsWith("/") &&
    !value.startsWith("\\") && !value.includes(":") &&
    ![...value].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
}

export function selectEvidence(
  report: Record<string, unknown>,
  relative: string,
  profile: string,
): { owner: Record<string, unknown>; entry: Record<string, unknown> } {
  const matchesProfile = (candidate: unknown): boolean =>
    typeof candidate === "string" && candidate.startsWith(profile);
  const owners = Array.isArray(report.reports)
    ? report.reports.map(record).filter((
      child,
    ): child is Record<string, unknown> =>
      child !== undefined &&
      typeof child.schema_version === "string" &&
      SUPPORTED_EVIDENCE_REPORTS.has(child.schema_version) &&
      matchesProfile(child.profile)
    )
    : report.profile === undefined || matchesProfile(report.profile)
    ? [report]
    : [];
  const matches: {
    owner: Record<string, unknown>;
    entry: Record<string, unknown>;
  }[] = [];
  for (const owner of owners) {
    if (!Array.isArray(owner.evidence)) continue;
    for (const raw of owner.evidence) {
      const item = record(raw);
      if (item?.spec === relative) matches.push({ owner, entry: item });
    }
  }
  if (matches.length !== 1 || !matches[0]) {
    depFail(
      `Trusted report must provide unique verifiedmark-report/0.3+ evidence for ${relative}.`,
    );
  }
  return matches[0];
}

export function validateEvidenceIdentity(
  ev: Record<string, unknown>,
  owner: Record<string, unknown>,
  relative: string,
  profilePrefix: string,
): string {
  if (ev.eligible !== true) {
    depFail(`Verification evidence for ${relative} is not eligible.`);
  }
  if (
    typeof ev.core !== "string" || !SUPPORTED_CORES.has(ev.core) ||
    typeof ev.profile !== "string" || !ev.profile.startsWith(profilePrefix) ||
    (typeof owner.profile === "string" && owner.profile !== ev.profile)
  ) {
    depFail(`Evidence core or profile does not match ${relative}.`);
  }
  return ev.profile;
}

export function validateEvidencePolicy(
  policyRaw: unknown,
  relative: string,
  declaredCaps: readonly Capability[],
  ceiling: readonly Capability[],
  attenuated: readonly Capability[] | undefined,
  specOverflow: OverflowMode | undefined,
  consumerOverflow: OverflowMode,
): OverflowMode {
  const policy = record(policyRaw);
  const perms = record(policy?.permissions);
  const overflow = policy?.overflow;
  if (
    !policy || !perms || typeof overflow !== "string" ||
    !overflowModes.has(overflow) || perms.mode !== "only" ||
    !Array.isArray(perms.capabilities)
  ) {
    depFail(`Invalid effective_policy in evidence for ${relative}.`);
  }
  const evCaps: Capability[] = [];
  for (const rawCap of perms.capabilities) {
    if (typeof rawCap !== "string" || !rawCap) {
      depFail(`Invalid capability in evidence for ${relative}.`);
    }
    if (rawCap === "pure") continue;
    if (!knownCaps.has(rawCap)) {
      depFail(`Unknown capability ${rawCap} in evidence for ${relative}.`);
    }
    const cap = rawCap as Capability;
    if (!ceiling.includes(cap) || (attenuated && !attenuated.includes(cap))) {
      depFail(`Foreign import ${relative} widens permissions.`);
    }
    evCaps.push(cap);
  }
  if (declaredCaps.some((cap) => !evCaps.includes(cap))) {
    depFail(
      `Evidence effective_policy permissions do not match ${relative}.`,
    );
  }
  const mode = overflow as OverflowMode;
  if (specOverflow !== undefined) {
    enforceOverflowCeiling(mode, specOverflow, "dependencies");
  }
  enforceOverflowCeiling(mode, consumerOverflow, "dependencies");
  return mode;
}

export async function validateArtifactBinding(
  rawArtifact: unknown,
  specPath: string,
  profile: string,
  root: string,
): Promise<ArtifactBinding | undefined> {
  if (rawArtifact === undefined) return undefined;
  const item = record(rawArtifact);
  if (
    !item || typeof item.path !== "string" || !isSafeRelPath(item.path) ||
    typeof item.digest !== "string" || typeof item.abi !== "string" || !item.abi
  ) {
    depFail(`Invalid artifact binding in evidence for ${specPath}.`);
  }
  if (profile.startsWith("verifiedmark-wasm/") && !WASM_ABI.test(item.abi)) {
    depFail(`Unsupported WebAssembly artifact ABI ${item.abi}.`);
  }
  const fullPath = resolveWorkspacePath(root, item.path, root);
  if (
    specPath.endsWith(".wasm.v.md") &&
    fullPath !== modulePaths(specPath).artifact
  ) {
    depFail(`Evidence artifact path ${item.path} does not match ${specPath}.`);
  }
  if (!await regularPath(fullPath)) {
    depFail(`Missing regular attested artifact at ${item.path}.`);
  }
  const artifactBytes = await Deno.readFile(fullPath);
  if (!await matchesDigest(artifactBytes, item.digest)) {
    depFail(`Trusted artifact digest does not match ${item.path}.`);
  }
  return { path: item.path, digest: item.digest, abi: item.abi };
}

export async function validateCheckedInputs(
  rawInputs: unknown,
  relative: string,
  root: string,
): Promise<void> {
  const inputs = record(rawInputs);
  if (!inputs) {
    depFail(`Evidence for ${relative} requires a checked_inputs object.`);
  }
  for (const [inputRel, inputDigest] of Object.entries(inputs)) {
    if (!isSafeRelPath(inputRel)) {
      depFail(
        `Unsafe checked_inputs path ${inputRel} in evidence for ${relative}.`,
      );
    }
    const fullPath = resolveWorkspacePath(root, inputRel, root);
    if (!await regularPath(fullPath)) {
      depFail(`Missing checked input ${inputRel} for ${relative}.`);
    }
    const inputBytes = await Deno.readFile(fullPath);
    if (!await matchesDigest(inputBytes, inputDigest)) {
      depFail(`Checked input digest does not match ${inputRel}.`);
    }
  }
}
