import type { ReactNode } from "react";
import { requireAuth } from "@/server/auth/server";
import { AppShell } from "@/components/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user } = await requireAuth();
  return <AppShell user={user}>{children}</AppShell>;
}
