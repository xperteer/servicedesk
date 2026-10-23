import type { Metadata, Viewport } from "next";
import { assertPortalHost } from "@/modules/portal/current";

export const metadata: Metadata = {
  title: { default: "xperteer Kundenportal", template: "%s – xperteer Kundenportal" },
  description: "Tickets beim xperteer Support eröffnen und verfolgen",
};
export const dynamic = "force-dynamic";
/** Browserleiste in der Farbe des Kopfbands. */
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#2b3378" },
    { media: "(prefers-color-scheme: dark)", color: "#181d48" },
  ],
};

/** Kundenportal (docs/PORTAL.md): eigenes, schlichtes Layout – nicht der Arbeitsbereich der Mitarbeiter. */
export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  await assertPortalHost();
  return <div className="portal min-h-dvh bg-canvas">{children}</div>;
}
