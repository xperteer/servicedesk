import type { Metadata } from "next";
import { portalText } from "@/lib/i18n/portal";
import { currentPortalLanguage } from "@/modules/portal/current";
import { notFound } from "next/navigation";
import { PortalArticleView } from "@/components/portal/knowledge";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage()).meta.knowledge };
}

export default async function PortalArticlePage({ params }: { params: Promise<{ number: string }> }) {
  const { number } = await params;
  if (!/^\d{1,9}$/.test(number)) notFound();
  return <PortalArticleView number={Number(number)} />;
}
