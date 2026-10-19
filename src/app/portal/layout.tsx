import type { Metadata } from "next";
import { assertPortalHost } from "@/modules/portal/current";

export const metadata: Metadata = {
  title: { default: "xperteer Kundenportal", template: "%s – xperteer Kundenportal" },
  description: "Tickets beim xperteer Support eröffnen und verfolgen",
};
export const dynamic = "force-dynamic";

/** Kundenportal (docs/PORTAL.md): eigenes, schlichtes Layout – nicht der Arbeitsbereich der Mitarbeiter. */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  await assertPortalHost();
  return <div className="portal min-h-dvh bg-canvas">{children}</div>;
}
