import type { Metadata } from "next";
import { KnowledgeNewScreen } from "@/components/knowledge/knowledge-screens";

export const metadata: Metadata = { title: "Neuer Wissensartikel" };

export default function NewKnowledgePage() {
  return <KnowledgeNewScreen />;
}
