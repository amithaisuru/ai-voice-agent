"use client";

import Link from "next/link";
import { AudioLines, ListTodo, Users } from "lucide-react";
import { cn } from "@/lib/utils";

const links = [
  { href: "/", label: "Voice", icon: AudioLines },
  { href: "/tasks", label: "Tasks", icon: ListTodo },
  { href: "/people", label: "People", icon: Users },
];

export function AppNav({
  active,
  onNavigate,
}: {
  active: string;
  onNavigate?: () => void;
}) {
  return (
    <nav className="app-nav" aria-label="Main navigation">
      {links.map(({ href, label, icon: Icon }) => (
        <Link
          key={href}
          href={href}
          onClick={onNavigate}
          aria-current={active === href ? "page" : undefined}
          className={cn("nav-link", active === href && "nav-link-active")}
        >
          <Icon className="size-[18px]" aria-hidden="true" />
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}

export function Brand() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="brand-mark">
        <AudioLines className="size-5" aria-hidden="true" />
      </span>
      <span className="text-[17px] font-semibold tracking-tight">
        voice<span className="text-blue-400">.</span>
      </span>
    </span>
  );
}
