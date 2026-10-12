import type { Metadata } from "next";
import { CustomerScreen } from "@/components/customers/customer-screen";

export const metadata: Metadata = { title: "Kunde" };

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CustomerScreen key={id} id={id} />;
}
