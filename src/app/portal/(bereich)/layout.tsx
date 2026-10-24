import { redirect } from "next/navigation";
import { PortalProvider } from "@/components/portal/context";
import { env } from "@/lib/env";
import { portalHref } from "@/lib/portal-host";
import { currentPortalLanguage, getPortalSession } from "@/modules/portal/current";

/** Alle Seiten des Portals außer der Anmeldung erfordern eine gültige Portal-Sitzung. */
export default async function PortalAreaLayout({ children }: { children: React.ReactNode }) {
  const prefix = env().portal.pathPrefix;
  const session = await getPortalSession();
  if (!session) redirect(portalHref("/anmelden", prefix));
  const c = session.contact;
  // Sprache: Wahl im Portal, sonst die des Ansprechpartners (bzw. Standard seines Kunden).
  const lang = await currentPortalLanguage(c.language);
  return (
    <PortalProvider prefix={prefix} lang={lang} me={{ name: c.name, email: c.email, organizationName: c.organizationName, seesAllCompanyTickets: c.seesAllCompanyTickets }}>
      {children}
    </PortalProvider>
  );
}
