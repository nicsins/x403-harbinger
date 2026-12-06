import type { Metadata } from "next";
import { social } from "@/lib/seo";
import { allowDemoGrant } from "@/lib/grant";
import { NotifyDesk } from "./notify-desk";

export const metadata: Metadata = social("/notify", {
  title: "Settle a ping",
  description: "See the Harbinger 403 challenge for a watch, then pay on /pay for an access code. Pings fire only after a real move.",
});

export default function NotifyPage() {
  // The demo grant only works where the server accepts it (preview/dev). Production gets the real /pay path.
  return <NotifyDesk demo={allowDemoGrant()} />;
}
