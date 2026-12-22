/** Portafilter's programmatic verifier API. */
export {
  type VerificationOptions,
  type VerificationReport,
  verify,
} from "./src/verify.ts";
export type {
  ArtifactBinding,
  CompletenessMetric,
  Diagnostic,
  EffectivePolicy,
  VerificationEvidence,
  Witness,
} from "./src/model.ts";
export {
  type CoreDocument,
  type CoreFunction,
  parseCore,
} from "./src/core/document.ts";
export type { ForeignAttestation } from "./src/attestations.ts";
