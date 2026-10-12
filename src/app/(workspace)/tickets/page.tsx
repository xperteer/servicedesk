import type { Metadata } from "next";
import { Suspense } from "react";
import { TicketListScreen } from "@/components/tickets/ticket-list-screen";

export const metadata: Metadata = { title: "Tickets" };

export default function TicketsPage() {
  return (
    <Suspense>
      <TicketListScreen />
    </Suspense>
  );
}
