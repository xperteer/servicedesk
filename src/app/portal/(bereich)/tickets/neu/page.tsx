import type { Metadata } from "next";
import { PortalNewTicket } from "@/components/portal/new-ticket";

export const metadata: Metadata = { title: "Neues Ticket" };

export default function PortalNewTicketPage() {
  return <PortalNewTicket />;
}
