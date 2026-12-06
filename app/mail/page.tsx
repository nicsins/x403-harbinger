import type { Metadata } from "next";
import { social } from "@/lib/seo";
import { allowDemoGrant } from "@/lib/grant";
import { MailDesk } from "./mail-desk";

export const metadata: Metadata = social("/mail", {
  title: "Mail rail",
  description: "AgentMail as a durable copy rail for Harbinger pings. Email delivery is paused; paid pings arrive on the live stream.",
});

export default function MailPage() {
  return <MailDesk demo={allowDemoGrant()} />;
}
