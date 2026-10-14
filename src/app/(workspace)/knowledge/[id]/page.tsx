import type { Metadata } from "next";
import { KnowledgeArticleScreen } from "@/components/knowledge/knowledge-screens";

export const metadata: Metadata = { title: "Wissensartikel" };

export default async function KnowledgeArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <KnowledgeArticleScreen key={id} id={id} />;
}
