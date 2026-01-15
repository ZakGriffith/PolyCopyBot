import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Polymarket Copy Trading Bot",
  description: "Copy trades from top Polymarket traders automatically",
};

export default function CopyBotLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}

