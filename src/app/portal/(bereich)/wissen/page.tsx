import type { Metadata } from "next";
import { PortalKnowledgeList } from "@/components/portal/knowledge";

export const metadata: Metadata = { title: "Wissen" };

export default function PortalKnowledgePage() {
  return <PortalKnowledgeList />;
}
