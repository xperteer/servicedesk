import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PortalPreviewFrame } from "@/components/portal/preview-frame";
import { NotFoundError } from "@/lib/errors";
import { requireCtx } from "@/modules/auth/current";
import { currentPortalLanguage } from "@/modules/portal/current";
import { auditPortalPreview, portalPreview, type PortalPreview } from "@/modules/portal/preview";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: { default: "Portal-Vorschau", template: "%s – Portal-Vorschau" }, robots: { index: false } };

/** Vorschau des Kundenportals aus Sicht eines Ansprechpartners – nur für angemeldete Mitarbeiter, nur lesend. */
export default async function PortalPreviewLayout({ children, params }: { children: React.ReactNode; params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  const ctx = await requireCtx(`/portal-vorschau/${contactId}`);
  let preview: PortalPreview;
  try {
    preview = await portalPreview(ctx, contactId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  await auditPortalPreview(ctx, preview);
  const lang = await currentPortalLanguage(preview.language);
  const c = preview.contact;
  return (
    <div className="portal min-h-dvh bg-canvas">
      <PortalPreviewFrame
        contactId={c.id}
        organizationId={c.organizationId}
        me={{ name: c.name, email: c.email, organizationName: preview.organizationName, seesAllCompanyTickets: c.seesAllCompanyTickets }}
        lang={lang}
        portalAccess={preview.portalAccess}
      >
        {children}
      </PortalPreviewFrame>
    </div>
  );
}
