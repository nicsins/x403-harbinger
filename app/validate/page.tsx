import type { Metadata } from "next";
import { isValidateProbeEnabled } from "@/lib/validate-engine";
import { resolveValidateMusicSrc } from "@/lib/validate-music";
import { ValidateSandbox } from "./sandbox";
import "./polish.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Validate — x403 Harbinger",
  description:
    "Free hosted x403-validate conformance sandbox. Paste an HTTP trace (JSON or HAR) for offline MUST/SHOULD grading, with no paywall and nothing stored.",
};

export default function ValidatePage() {
  const probeEnabled = isValidateProbeEnabled();
  const musicSrc = resolveValidateMusicSrc();
  return <ValidateSandbox probeEnabled={probeEnabled} musicSrc={musicSrc} />;
}
