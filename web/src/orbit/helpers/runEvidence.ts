// ADR-112, ADR-181 (S6). The rule for "reported done" and "verified" lives in the shared package, so the sidecar (the delivery check of the CEO) and
// the window use the same one. This file keeps the old import path of the window.
export { type EvidenceItem, type RunEvidence, isCheckCommand, runEvidence } from "@orbit/shared/runEvidence";
