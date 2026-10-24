import type { Metadata } from "next";
import { portalText } from "@/lib/i18n/portal";
import { currentPortalLanguage } from "@/modules/portal/current";
import { PortalKnowledgeList } from "@/components/portal/knowledge";

export async function generateMetadata(): Promise<Metadata> {
  return { title: portalText(await currentPortalLanguage()).meta.knowledge };
}

export default function PortalKnowledgePage() {
  return <PortalKnowledgeList />;
}
