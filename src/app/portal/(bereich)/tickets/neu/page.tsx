import type { Metadata } from "next";
import { portalText } from "@/lib/i18n/portal";
import { currentPortalLanguage } from "@/modules/portal/current";
import { PortalNewTicket } from "@/components/portal/new-ticket";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage()).meta.newTicket };
}

export default function PortalNewTicketPage() {
  return <PortalNewTicket />;
}
