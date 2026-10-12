import { Shell } from "@/components/workspace/shell";
import { requireCtx } from "@/modules/auth/current";

export const dynamic = "force-dynamic";

/** Alle Arbeitsbereiche erfordern eine gültige Sitzung. */
export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireCtx();
  return <Shell user={ctx.user!}>{children}</Shell>;
}
