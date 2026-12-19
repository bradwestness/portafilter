/** Portafilter's programmatic verifier API. */
export {
  type VerificationOptions,
  type VerificationReport,
  verify,
} from "./src/verify.ts";
export type {
  ArtifactBinding,
  Diagnostic,
  EffectivePolicy,
  VerificationEvidence,
  Witness,
} from "./src/model.ts";
export { type CoreDocument, parseCore } from "./src/core/document.ts";
export type { ForeignAttestation } from "./src/attestations.ts";
