import type { Metadata } from "next";
import { CustomerListScreen } from "@/components/customers/customer-list-screen";

export const metadata: Metadata = { title: "Kunden" };

export default function CustomersPage() {
  return <CustomerListScreen />;
}
