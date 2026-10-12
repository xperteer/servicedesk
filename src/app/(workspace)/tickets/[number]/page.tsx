import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TicketScreen } from "@/components/tickets/ticket-screen";

export async function generateMetadata({ params }: { params: Promise<{ number: string }> }): Promise<Metadata> {
  return { title: `Ticket #${(await params).number}` };
}

export default async function TicketPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  // `key` setzt den Zustand der Ansicht beim Wechsel zwischen Ticket-Tabs zurück.
  return <TicketScreen key={number} number={Number(number)} />;
}
