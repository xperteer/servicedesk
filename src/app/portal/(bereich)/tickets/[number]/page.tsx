import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PortalTicketDetail } from "@/components/portal/ticket-detail";

export async function generateMetadata({ params }: { params: Promise<{ number: string }> }): Promise<Metadata> {
  return { title: `Ticket #${(await params).number}` };
}

export default async function PortalTicketPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  return <PortalTicketDetail number={Number(number)} />;
}
