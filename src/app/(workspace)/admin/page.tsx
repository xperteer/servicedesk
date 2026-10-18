import type { Metadata } from "next";
import { AdminScreen } from "@/components/admin/admin-screen";
import { EmptyState } from "@/components/ui/misc";
import { requireCtx } from "@/modules/auth/current";
import { can } from "@/modules/auth/permissions";

export const metadata: Metadata = { title: "Verwaltung" };

export default async function AdminPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const ctx = await requireCtx("/admin");
  const { tab } = await searchParams;
  const initialTab = typeof tab === "string" ? tab : undefined;
  // Die API prüft jede Berechtigung erneut; hier wird nur die Oberfläche ausgeblendet.
  if (!can(ctx, "user.manage")) {
    return <EmptyState title="Dieser Bereich ist Administratoren vorbehalten" hint="Wenden Sie sich an einen Administrator, wenn Sie Stammdaten oder Benutzer ändern möchten." />;
  }
  return <AdminScreen initialTab={initialTab} />;
}
