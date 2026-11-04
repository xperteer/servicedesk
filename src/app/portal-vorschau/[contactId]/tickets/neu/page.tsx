import { PortalBand, PortalMain } from "@/components/portal/shell";

/** In der Vorschau wird nichts angelegt – nur der Hinweis, was der Kunde hier tun kann. */
export default function PortalPreviewNewTicket() {
  return (
    <>
      <PortalBand title="Neues Ticket" subtitle="Hier eröffnet der Kunde ein Ticket mit Betreff, Beschreibung, Dringlichkeit und Anhängen." />
      <PortalMain>
        <p className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-5 py-4 text-ink-2">In der Vorschau lassen sich keine Tickets eröffnen.</p>
      </PortalMain>
    </>
  );
}
