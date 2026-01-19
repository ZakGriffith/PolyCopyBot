"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCopyBotStore } from "../_store";

const coreNavItems = [
  { href: "/copybot", label: "Dashboard" },
  { href: "/copybot/addresses", label: "Watched Addresses" },
  { href: "/copybot/trades", label: "Trade History" },
  { href: "/copybot/positions", label: "Positions" },
];

const streamNavItems = [
  { href: "/copybot/stream", label: "Trade Stream" },
  { href: "/copybot/stream-traders", label: "Stream Traders" },
];

const otherNavItems = [
  { href: "/copybot/performance", label: "📊 Performance" },
];

export function CopyBotNavigation() {
  const pathname = usePathname();
  const { status } = useCopyBotStore();
  const tradeStreamEnabled = status?.tradeStream?.enabled ?? false;

  const navItems = [
    ...coreNavItems,
    ...(tradeStreamEnabled ? streamNavItems : []),
    ...otherNavItems,
  ];

  return (
    <nav className="flex gap-2 mb-6 flex-wrap">
      {navItems.map((item) => {
        const isActive = pathname === item.href;
        return (
          <Link
            key={item.href}
            href={item.href}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              isActive
                ? "bg-indigo-600 text-white"
                : "bg-slate-800/50 text-slate-400 hover:text-white hover:bg-slate-700"
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}

