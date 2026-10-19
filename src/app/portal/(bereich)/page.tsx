import type { Metadata } from "next";
import { PortalTicketList } from "@/components/portal/ticket-list";

export const metadata: Metadata = { title: "Meine Tickets" };

export default function PortalHome() {
  return <PortalTicketList />;
}
