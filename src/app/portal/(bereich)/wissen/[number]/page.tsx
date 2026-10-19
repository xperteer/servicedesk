import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PortalArticleView } from "@/components/portal/knowledge";

export const metadata: Metadata = { title: "Wissen" };

export default async function PortalArticlePage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  return <PortalArticleView number={Number(number)} />;
}
