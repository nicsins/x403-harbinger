import type { Metadata } from "next";
import { isValidateProbeEnabled } from "@/lib/validate-engine";
import { ValidateSandbox } from "./sandbox";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Validate — x403 Harbinger",
  description:
    "Free hosted x403-validate conformance sandbox. Paste an HTTP trace (JSON or HAR) for offline MUST/SHOULD grading, with no paywall and nothing stored.",
};

export default function ValidatePage() {
  const probeEnabled = isValidateProbeEnabled();
  return <ValidateSandbox probeEnabled={probeEnabled} />;
}
