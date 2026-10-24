import { describe, expect, it } from "vitest";
import { AUDIT_ACTION_LABEL, auditActionLabel, auditValue, describeAuditEntry } from "./audit-text";
import { formatDate, formatDateTime } from "./format";

/** Währungsbeträge enthalten ein geschütztes Leerzeichen vor dem Euro-Zeichen. */
const plain = (text: string) => text.replace(/\u00a0/g, " ");

describe("Audit-Log: lesbare Darstellung", () => {
  it("übersetzt Aktionscodes und lässt unbekannte sichtbar", () => {
    expect(auditActionLabel("ticket.update")).toBe("Ticket geändert");
    expect(auditActionLabel("auth.login_denied")).toBe("Anmeldung abgelehnt");
    expect(auditActionLabel("zukunft.aktion")).toBe("zukunft.aktion");
  });

  it("kennt eine Bezeichnung für jede Aktion, die die Anwendung protokolliert", () => {
    const written = [
      "auth.login", "auth.login_denied", "auth.logout",
      "ticket.create", "ticket.update", "ticket.merge", "ticket.link", "ticket.unlink", "ticket.followup_due", "ticket.auto_close", "ticket.delete", "ticket.restore", "ticket.purge",
      "comment.create", "attachment.upload", "attachment.delete",
      "time_entry.create", "time_entry.update", "time_entry.delete", "time_entry.approve", "time_entry.unapprove",
      "export.create", "export.download",
      "organization.create", "organization.update", "organization.logo_fetch", "organization.logo_upload", "organization.logo_remove", "contact.create", "contact.update", "contract.create", "contract.update",
      "category.create", "category.update", "service_type.create", "service_type.update",
      "sla_policy.create", "sla_policy.update", "sla_policy.delete",
      "user.create", "user.update", "view.create", "view.update", "view.delete",
      "lexware.settings_update", "lexware.test", "lexware.sync",
      "mail.receive", "mail.assign", "mail.forward_import", "mail.settings_update",
    ];
    expect(written.filter((a) => !AUDIT_ACTION_LABEL[a])).toEqual([]);
  });

  it("beschreibt die Übernahme einer Weiterleitung eines Mitarbeiters", () => {
    expect(describeAuditEntry({ action: "mail.forward_import", metadata: { staff: "sven@xperteer.example", originalFrom: "max@kunde.example", originalSentAt: "Montag, 20. Oktober 2026 10:15", result: "Neues Ticket" } })).toBe(
      "Neues Ticket: E-Mail von max@kunde.example, weitergeleitet von sven@xperteer.example; ursprünglich gesendet Montag, 20. Oktober 2026 10:15",
    );
    expect(describeAuditEntry({ action: "mail.settings_update", metadata: { acknowledgeStaffForwards: true } })).toBe("Eingangsbestätigung auch bei Weiterleitungen von Mitarbeitern");
  });

  it("zeigt Statuswechsel mit den Bezeichnungen der Oberfläche statt technischer Werte", () => {
    expect(describeAuditEntry({ action: "ticket.update", changes: { status: { from: "ON_HOLD", to: "OPEN" }, priority: { from: "NORMAL", to: "URGENT" }, assigneeId: { from: null, to: "Alex Demo" } } })).toBe(
      "Status: Zurückgestellt → Offen; Priorität: Normal → Dringend; Bearbeiter: – → Alex Demo",
    );
    expect(describeAuditEntry({ action: "contract.update", changes: { status: { from: "ACTIVE", to: "ENDED" } } })).toBe("Status: Aktiv → Beendet");
  });

  it("blendet interne Kennungen aus", () => {
    const link = describeAuditEntry({ action: "ticket.link", metadata: { type: "RELATES_TO", direction: "in", otherNumber: 1017, otherOrganizationId: "cmv5mxyvl00168m7drtv3i8s4" } });
    expect(link).toBe("Verwandt mit #1017");
    expect(describeAuditEntry({ action: "ticket.link", metadata: { type: "DUPLICATE_OF", direction: "in", otherNumber: 1001 } })).toBe("Hat Duplikat #1001");
    expect(describeAuditEntry({ action: "ticket.link", metadata: { type: "DUPLICATE_OF", direction: "out", otherNumber: 1002 } })).toBe("Duplikat von #1002");
    // SLA-Richtlinie wird nur als Kennung protokolliert: Die Änderung wird genannt, die Kennung nicht.
    expect(describeAuditEntry({ action: "contract.update", changes: { slaPolicyId: { from: "cm1", to: "cm2" } } })).toBe("SLA-Richtlinie: geändert");
    expect(describeAuditEntry({ action: "user.update", changes: { role: { from: "AGENT", to: "ADMIN" } }, metadata: { organizationIds: ["a", "b"] } })).toBe("Rolle: Agent → Administrator; Kundenzugriff: 2 Kunden");
  });

  it("formatiert Geld, Zeiten und Kalendertage", () => {
    expect(plain(describeAuditEntry({ action: "contract.update", changes: { hourlyRateCents: { from: 12500, to: 13000 }, includedMinutes: { from: null, to: 600 }, quotaPeriod: { from: "NONE", to: "MONTH" }, validTo: { from: null, to: "2027-12-31T00:00:00.000Z" } } }))).toBe(
      "Stundensatz: 125,00 € → 130,00 €; Kontingent: – → 10:00 h; Kontingentperiode: Kein Kontingent → pro Monat; Gültig bis: – → 31.12.2027",
    );
    expect(describeAuditEntry({ action: "time_entry.create", metadata: { durationMinutes: 20, billableMinutes: 30, billable: true, serviceType: "Support", source: "TIMER" } })).toBe("0:20 h Support; abrechenbar 0:30 h; per Timer gemessen");
    expect(describeAuditEntry({ action: "time_entry.create", metadata: { durationMinutes: 70, billableMinutes: 0, billable: false, serviceType: "Intern", source: "MANUAL" } })).toBe("1:10 h Intern; nicht abrechenbar");
    expect(plain(describeAuditEntry({ action: "export.create", metadata: { number: 3, entryCount: 1, totalBillableMinutes: 30, totalAmountCents: 6250 } }))).toBe("Export 3; 1 Buchung; 0:30 h; 62,50 €");
    expect(describeAuditEntry({ action: "time_entry.update", changes: { billable: { from: true, to: false }, description: { from: "alt", to: "neu" } } })).toBe("Abrechenbar: ja → nein; Tätigkeit: alt → neu");
    expect(auditValue("followUpAt", "2026-10-11T07:00:00.000Z")).toBe(formatDateTime("2026-10-11T07:00:00.000Z"));
  });

  it("beschreibt Papierkorb, Wiederherstellen und endgültiges Löschen", () => {
    expect(describeAuditEntry({ action: "ticket.delete", metadata: { number: 1042, purgeAt: "2026-11-14T10:00:00.000Z" } })).toBe(`#1042; endgültige Löschung am ${formatDate("2026-11-14T10:00:00.000Z")}`);
    expect(describeAuditEntry({ action: "ticket.restore", metadata: { number: 1042, deletedAt: "2026-10-15T10:00:00.000Z", unassigned: "Kim Beispiel" } })).toBe("#1042 aus dem Papierkorb; Zuweisung an Kim Beispiel aufgehoben (kein Zugriff mehr)");
    expect(describeAuditEntry({ action: "ticket.purge", metadata: { number: 1042, reason: "retention", attachments: 2, mails: 1 } })).toBe("#1042; nach Ablauf der Aufbewahrungsfrist im Papierkorb; 2 Anhänge; 1 E-Mail");
    expect(describeAuditEntry({ action: "ticket.purge", metadata: { number: 7, reason: "manual", attachments: 0, mails: 0 } })).toBe("#7; sofort aus dem Papierkorb");
  });

  it("beschreibt die Aktionen zum Kundenlogo", () => {
    expect(describeAuditEntry({ action: "organization.logo_fetch", metadata: { found: true, domain: "kunde.de", sourceUrl: "https://www.kunde.de/apple-touch-icon.png", format: "PNG", width: 180, height: 180 } })).toBe(
      "gefunden auf kunde.de; https://www.kunde.de/apple-touch-icon.png; PNG, 180 × 180 px",
    );
    expect(describeAuditEntry({ action: "organization.logo_fetch", metadata: { found: false, reason: "kunde.de ist nicht auflösbar." } })).toBe("kein Logo gefunden: kunde.de ist nicht auflösbar.");
    expect(plain(describeAuditEntry({ action: "organization.logo_upload", metadata: { format: "PNG", sizeBytes: 2048, width: 64, height: 64 } }))).toBe("PNG, 2 KB, 64 × 64 px");
    expect(describeAuditEntry({ action: "organization.logo_remove", metadata: { hadLogo: true, source: "FETCHED" } })).toBe("automatische Suche abgeschaltet");
  });

  it("beschreibt Anmeldungen, Nachrichten und Anhänge", () => {
    expect(describeAuditEntry({ action: "auth.login", metadata: { method: "ENTRA" } })).toBe("über Microsoft Entra ID");
    expect(describeAuditEntry({ action: "auth.login", metadata: { method: "DEV" } })).toBe("über die Entwicklungs-Anmeldung");
    expect(describeAuditEntry({ action: "auth.login_denied", metadata: { method: "ENTRA", reason: "not_provisioned", email: "fremd@example.com" } })).toBe("fremd@example.com: kein Zugang eingerichtet");
    expect(describeAuditEntry({ action: "auth.logout" })).toBe("");
    expect(describeAuditEntry({ action: "comment.create", metadata: { kind: "INTERNAL_NOTE", visibility: "INTERNAL", attachments: 0 } })).toBe("Interne Notiz");
    expect(describeAuditEntry({ action: "comment.create", metadata: { kind: "PUBLIC_REPLY", visibility: "PUBLIC", attachments: 2 } })).toBe("Öffentliche Antwort; 2 Anhänge");
    expect(describeAuditEntry({ action: "attachment.upload", metadata: { fileName: "protokoll.log", mimeType: "text/plain", sizeBytes: 2048 } })).toBe("protokoll.log (2 KB)");
    expect(describeAuditEntry({ action: "ticket.create", metadata: { number: 1017, channel: "EMAIL", priority: "HIGH" } })).toBe("Eingang: E-Mail; Priorität: Hoch");
    expect(describeAuditEntry({ action: "ticket.auto_close", metadata: { afterDays: 14 } })).toBe("14 Tage nach „Gelöst“");
  });

  it("kürzt lange Texte und zeigt unbekannte Aktionen mit ihren Angaben", () => {
    const long = "x".repeat(300);
    const text = describeAuditEntry({ action: "organization.update", changes: { technicalNotes: { from: null, to: long } } });
    expect(text.startsWith("Systemlandschaft: – → xxx")).toBe(true);
    expect(text.length).toBeLessThan(130);
    expect(describeAuditEntry({ action: "category.update", metadata: { name: "EDI", isActive: false, description: "Elektronischer Datenaustausch" } })).toBe("Name: EDI; Aktiv: nein; Beschreibung: Elektronischer Datenaustausch");
    expect(describeAuditEntry({ action: "zukunft.aktion", metadata: { hinweis: "bleibt sichtbar", fremdId: "cm123" } })).toBe("hinweis: bleibt sichtbar");
  });

  it("beschreibt Einstellungen, Verbindungstest und Abgleich mit Lexware Office – ohne den Schlüssel", () => {
    expect(describeAuditEntry({ action: "lexware.settings_update", metadata: { apiKey: "set", enabled: true } })).toBe("API-Schlüssel hinterlegt; Abgleich eingeschaltet");
    expect(describeAuditEntry({ action: "lexware.settings_update", metadata: { apiKey: "removed", enabled: false } })).toBe("API-Schlüssel entfernt; Abgleich ausgeschaltet");
    expect(describeAuditEntry({ action: "lexware.test", metadata: { ok: false, failedStep: "Anmeldung" } })).toBe("fehlgeschlagen im Schritt „Anmeldung“");
    expect(describeAuditEntry({ action: "lexware.sync", metadata: { trigger: "manual", ok: true, created: 2, updated: 1, skipped: 3, errors: 0, contactsCreated: 4, contactsUpdated: 0, archived: 1, conflicts: 2 } })).toBe(
      "von Hand gestartet; Kunden: 2 neu, 1 aktualisiert, 3 übersprungen, 0 Fehler; Ansprechpartner: 4 neu, 0 aktualisiert; 1 Kunde archiviert; 2 Konflikte",
    );
    expect(describeAuditEntry({ action: "lexware.sync", metadata: { trigger: "schedule", ok: false, created: 0, updated: 0, skipped: 0, errors: 0, error: "API-Schlüssel ungültig" } })).toBe(
      "stündlicher Lauf; Kunden: 0 neu, 0 aktualisiert, 0 übersprungen, 0 Fehler; abgebrochen: API-Schlüssel ungültig",
    );
    expect(describeAuditEntry({ action: "organization.create", metadata: { name: "Muster GmbH", source: "lexware", lexwareCustomerNumber: "10001" } })).toBe("Name: Muster GmbH; aus Lexware Office");
    expect(describeAuditEntry({ action: "organization.update", changes: { isActive: { from: true, to: false } }, metadata: { source: "lexware", linked: true, lexwareCustomerNumber: "10001", archived: true } })).toBe(
      "Aktiv: ja → nein; aus Lexware Office; mit Lexware-Kunde 10001 verknüpft; in Lexware archiviert – deaktiviert",
    );
  });
});
