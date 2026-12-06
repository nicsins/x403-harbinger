import type { Metadata } from "next";
import { allowDemoGrant } from "@/lib/grant";
import { NotifyDesk } from "./notify-desk";

export const metadata: Metadata = {
  title: "Settle a ping",
  description: "See the Harbinger 403 challenge for a watch, then pay on /pay for an access code. Pings fire only after a real move.",
  alternates: { canonical: "https://www.x403-harbinger.com/notify" },
};

export default function NotifyPage() {
  // The demo grant only works where the server accepts it (preview/dev). Production gets the real /pay path.
  return <NotifyDesk demo={allowDemoGrant()} />;
}
