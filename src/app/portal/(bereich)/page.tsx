import type { Metadata } from "next";
import { portalText } from "@/lib/i18n/portal";
import { currentPortalLanguage } from "@/modules/portal/current";
import { PortalTicketList } from "@/components/portal/ticket-list";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage()).meta.myTickets };
}

export default function PortalHome() {
  return <PortalTicketList />;
}
