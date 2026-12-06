import type { Metadata } from "next";
import { allowDemoGrant } from "@/lib/grant";
import { MailDesk } from "./mail-desk";

export const metadata: Metadata = {
  title: "Mail rail",
  description: "AgentMail as a durable copy rail for Harbinger pings. Email delivery is paused; paid pings arrive on the live stream.",
  alternates: { canonical: "https://www.x403-harbinger.com/mail" },
};

export default function MailPage() {
  return <MailDesk demo={allowDemoGrant()} />;
}
