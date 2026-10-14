import type { Metadata } from "next";
import { KnowledgeListScreen } from "@/components/knowledge/knowledge-screens";

export const metadata: Metadata = { title: "Wissen" };

export default function KnowledgePage() {
  return <KnowledgeListScreen />;
}
