import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { Shell } from "@/components/workspace/shell";
import { env } from "@/lib/env";
import { isPortalHost } from "@/lib/portal-host";
import { requireCtx } from "@/modules/auth/current";

export const dynamic = "force-dynamic";

/** Alle Arbeitsbereiche erfordern eine gültige Sitzung. */
export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  // Zweite Sicherung neben dem Proxy: Auf dem Host des Kundenportals gibt es keinen Arbeitsbereich.
  if (isPortalHost((await headers()).get("host"), env().portal.hostname)) notFound();
  const ctx = await requireCtx();
  return <Shell user={ctx.user!}>{children}</Shell>;
}
