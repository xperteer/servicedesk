import { notFound } from "next/navigation";
import { PortalArticleView } from "@/components/portal/knowledge";

export default async function PortalPreviewArticlePage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  return <PortalArticleView number={Number(number)} />;
}
