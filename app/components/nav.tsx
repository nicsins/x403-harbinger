"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [
  { href: "/", label: "Protocol" },
  { href: "/services", label: "Services" },
  { href: "/desk", label: "Desk" },
  { href: "/edge", label: "Edge" },
  { href: "/agency", label: "Agency" },
  { href: "/validate", label: "Validate" },
  { href: "/spec", label: "Spec" },
  { href: "/docs", label: "Docs" },
  { href: "/directory", label: "Directory" },
  { href: "/crawlers", label: "Crawlers" },
  { href: "/notify", label: "Notify" },
  { href: "/mail", label: "Mail rail" },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav className="nav">
      {NAV.map((n) => (
        <Link key={n.href} href={n.href} className={path === n.href ? "on" : ""}>
          {n.label}
        </Link>
      ))}
    </nav>
  );
}
