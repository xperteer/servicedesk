import type { Metadata, Viewport } from "next";
import { portalText } from "@/lib/i18n/portal";
import { assertPortalHost, currentPortalLanguage } from "@/modules/portal/current";

/** Titel und Beschreibung in der Sprache des Portals (Deutsch oder Englisch). */
export async function generateMetadata(): Promise<Metadata> {
  const t = portalText(await currentPortalLanguage());
  return { title: { default: t.meta.title, template: `%s – ${t.meta.title}` }, description: t.meta.description };
}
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
