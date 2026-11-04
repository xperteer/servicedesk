import { notFound } from "next/navigation";
import { PortalTicketDetail } from "@/components/portal/ticket-detail";

export default async function PortalPreviewTicketPage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  return <PortalTicketDetail number={Number(number)} />;
}
