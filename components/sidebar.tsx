"use client";

import { Briefcase, ClipboardCheck, FileText, History, LayoutDashboard, Mail, Search, Settings, Star, Trash2, UserRound, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "./ui";

type Item = { href: string; label: string; icon: LucideIcon };

const GROUPS: { label: string; items: Item[] }[] = [
  {
    label: "Discover",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
      { href: "/search", label: "Job Search", icon: Search },
      { href: "/saved", label: "Saved Jobs", icon: Star },
    ],
  },
  {
    label: "Apply",
    items: [
      { href: "/email-applications", label: "Email Applications", icon: Mail },
      { href: "/form-applications", label: "Form Applications", icon: ClipboardCheck },
    ],
  },
  {
    label: "Track",
    items: [
      { href: "/applied", label: "Applied Jobs", icon: Briefcase },
      { href: "/email-history", label: "Email History", icon: History },
      { href: "/trash", label: "Trash", icon: Trash2 },
    ],
  },
  {
    label: "You",
    items: [
      { href: "/profile", label: "Resume & Profile", icon: UserRound },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
];

export function SidebarNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex gap-1 overflow-x-auto px-3 py-2 md:block md:space-y-5 md:overflow-visible md:px-3 md:py-4">
      {GROUPS.map((group) => (
        <div key={group.label} className="flex gap-1 md:block">
          <p className="hidden px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-faint md:block">{group.label}</p>
          <ul className="flex gap-1 md:block md:space-y-0.5">
            {group.items.map(({ href, label, icon: Icon }) => {
              const active = pathname === href || pathname.startsWith(`${href}/`);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cx(
                      "flex items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-sm transition-colors",
                      active ? "bg-surface-2 font-medium text-text" : "text-muted hover:bg-surface-2 hover:text-text",
                    )}
                  >
                    <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                    {label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function SidebarBrand() {
  return (
    <Link href="/dashboard" className="flex items-center gap-2 px-5 py-4 text-sm font-semibold tracking-tight">
      <FileText aria-hidden className="size-4" strokeWidth={2} />
      Job Agent
    </Link>
  );
}
