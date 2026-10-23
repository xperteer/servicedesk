/**
 * DEMO-DATEN – ausschließlich für Entwicklung, Tests und Vorführungen.
 * Legt fiktive Benutzer, Kunden, Verträge, Tickets und Zeitbuchungen an.
 * Alle Firmen, Personen und Adressen sind frei erfunden.
 *
 *   npm run db:seed:demo
 *
 * Das Skript verweigert die Ausführung mit APP_ENV=production und wenn bereits Tickets existieren.
 */
import "dotenv/config";
import type { TicketPriority, TicketStatus } from "../src/generated/prisma/enums";
import type { Ctx } from "../src/lib/context";
import { disconnectDb, prisma } from "../src/lib/db";
import { env } from "../src/lib/env";
import { textToHtml } from "../src/lib/html";
import { createCommentSchema, createTicketSchema, type CommentKind } from "../src/modules/tickets/schemas";
import { addComment, createTicket, linkTickets, updateTicket } from "../src/modules/tickets/service";
import { createTimeEntry, setApproval } from "../src/modules/time/service";
import { createMacro } from "../src/modules/automation/macros";
import { macroSchema, ruleSchema } from "../src/modules/automation/schemas";
import { createRule } from "../src/modules/automation/service";
import { seedBase } from "./seed";
import { seedDemoHistory } from "./seed-demo-history";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Zeitpunkt vor `days` Tagen um `hour`:`minute` Uhr (Ortszeit des Servers); Wochenenden werden auf Freitag gelegt. */
function ago(days: number, hour = 9, minute = 0): Date {
  const d = new Date(Date.now() - days * DAY);
  d.setHours(hour, minute, 0, 0);
  if (d.getDay() === 0) d.setDate(d.getDate() - 2);
  if (d.getDay() === 6) d.setDate(d.getDate() - 1);
  return d > new Date() ? new Date(Date.now() - 10 * 60_000) : d;
}
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

type Msg = { kind: CommentKind; by: "admin" | "agent"; afterHours: number; text?: string; html?: string; setStatus?: TicketStatus };
type Time = { by: "admin" | "agent"; minutes: number; type: string; text: string; approve?: boolean };
type DemoTicket = {
  key: string;
  org: string;
  contact?: string;
  subject: string;
  body: string;
  priority?: TicketPriority;
  category: string;
  tags?: string[];
  createdDaysAgo: number;
  hour?: number;
  /** Für frische Tickets: Alter in Stunden relativ zum Seed-Zeitpunkt (hat Vorrang vor createdDaysAgo/hour). */
  createdHoursAgo?: number;
  assignee?: "admin" | "agent";
  channel?: "MANUAL" | "PHONE" | "EMAIL";
  messages?: Msg[];
  time?: Time[];
  finalStatus?: TicketStatus;
  followUpInDays?: number;
  followUpNote?: string;
};

const ORGS = [
  {
    key: "mueller",
    name: "Müller Maschinenbau GmbH",
    customerNumber: "K10010",
    domains: ["mueller-maschinenbau.example"],
    phone: "+49 2131 555010",
    address: "Industriestraße 14\n41460 Neuss",
    technicalNotes: "SAP Business One 10.0 FP 2305 auf SAP HANA 2.0 SPS 06\nB1if 2.0 (integrierter Server), 14 Szenarien\nEDI: AS2 über eigenen Konverter, Partner: 3 Großkunden\nFernzugriff: VPN + RDP auf SRV-SAP01",
    contacts: [
      // Mit Zugang zum Kundenportal (alle Tickets der Firma) – zum Ausprobieren über die Entwicklungs-Anmeldung des Portals.
      { key: "mueller_weber", firstName: "Sabine", lastName: "Weber", email: "s.weber@mueller-maschinenbau.example", phone: "+49 2131 555011", position: "IT-Leitung", isPrimary: true, portalAccess: true, portalSeesAllCompanyTickets: true },
      { key: "mueller_koch", firstName: "Tobias", lastName: "Koch", email: "t.koch@mueller-maschinenbau.example", position: "Leiter Versand" },
    ],
    contract: { name: "Wartungsvertrag Premium", number: "WV-2024-010", sla: "Premium", rate: 13500, included: 600, period: "MONTH" as const },
  },
  {
    key: "nordwind",
    name: "Nordwind Logistik AG",
    customerNumber: "K10022",
    domains: ["nordwind-logistik.example"],
    phone: "+49 40 555022",
    address: "Am Kai 7\n20457 Hamburg",
    technicalNotes: "SAP Business One 10.0 FP 2208 auf Microsoft SQL Server 2019\nService Layer hinter nginx (Webshop-Anbindung, ca. 4.000 Requests/Tag)\nOFTP2 mit zwei Automobilzulieferern",
    contacts: [
      { key: "nordwind_petersen", firstName: "Jan", lastName: "Petersen", email: "jan.petersen@nordwind-logistik.example", phone: "+49 40 555023", position: "Systemadministrator", isPrimary: true },
      { key: "nordwind_lange", firstName: "Miriam", lastName: "Lange", email: "m.lange@nordwind-logistik.example", position: "Leitung Finanzbuchhaltung" },
    ],
    contract: { name: "Supportvertrag Standard", number: "SV-2023-022", sla: "Standard", rate: 12500, included: 480, period: "QUARTER" as const },
  },
  {
    key: "schmitt",
    name: "Bäckerei Schmitt & Söhne KG",
    customerNumber: "K10035",
    domains: ["baeckerei-schmitt.example"],
    phone: "+49 6131 555035",
    address: "Marktplatz 3\n55116 Mainz",
    technicalNotes: "SAP Business One 9.3 PL 14 auf Microsoft SQL Server 2016\nMicrosoft 365 Business Standard, 22 Postfächer",
    contacts: [{ key: "schmitt_schmitt", firstName: "Helga", lastName: "Schmitt", email: "h.schmitt@baeckerei-schmitt.example", phone: "+49 6131 555036", position: "Kaufmännische Leitung", isPrimary: true }],
    contract: null,
  },
  {
    key: "alpenblick",
    name: "Alpenblick Pharma Vertrieb GmbH",
    customerNumber: "K10041",
    domains: ["alpenblick-pharma.example"],
    phone: "+49 89 555041",
    address: "Sonnenweg 21\n81377 München",
    technicalNotes: "SAP Business One 10.0 FP 2402 auf SAP HANA 2.0\nEDIFACT D.96A: ORDERS, DESADV, INVOIC mit vier Großhändlern\nÜbertragung per SFTP und AS2",
    contacts: [
      { key: "alpenblick_huber", firstName: "Markus", lastName: "Huber", email: "markus.huber@alpenblick-pharma.example", phone: "+49 89 555042", position: "Leiter Auftragsabwicklung", isPrimary: true },
      { key: "alpenblick_yilmaz", firstName: "Elif", lastName: "Yılmaz", email: "elif.yilmaz@alpenblick-pharma.example", position: "IT-Koordination" },
    ],
    contract: { name: "EDI-Betreuung und Support", number: "SV-2025-041", sla: "Premium", rate: 14000, included: 900, period: "MONTH" as const },
  },
  {
    key: "hansen",
    name: "Hansen Elektrotechnik GmbH",
    customerNumber: "K10058",
    domains: ["hansen-elektro.example"],
    phone: "+49 461 555058",
    address: "Fördestraße 88\n24937 Flensburg",
    technicalNotes: "SAP Business One 10.0 FP 2305 auf Microsoft SQL Server 2019\nIndividuelles Add-on „Etikettendruck“ (C#, DI API, .NET Framework 4.8)",
    contacts: [{ key: "hansen_nielsen", firstName: "Lars", lastName: "Nielsen", email: "lars.nielsen@hansen-elektro.example", phone: "+49 461 555059", position: "Geschäftsführer", isPrimary: true }],
    contract: { name: "Entwicklungs- und Supportvertrag", number: "EV-2024-058", sla: "Standard", rate: 13000, included: null, period: "NONE" as const },
  },
];

const TICKETS: DemoTicket[] = [
  {
    key: "b1if_deadlock",
    org: "mueller",
    contact: "mueller_weber",
    subject: "B1if: Deadlock beim Verarbeiten eingehender ORDERS",
    body: "Guten Morgen,\n\nseit gestern Abend bleiben eingehende Bestellungen im B1if hängen. Im Message Log steht:\n\nTransaction (Process ID 87) was deadlocked on lock resources with another process and has been chosen as the deadlock victim.\n\nBetroffen sind bisher 14 Nachrichten. Der Versand wartet auf die Aufträge – bitte dringend prüfen.",
    priority: "URGENT",
    category: "B1if / Integration",
    tags: ["b1if", "deadlock", "edi"],
    createdDaysAgo: 0,
    createdHoursAgo: 1.5,
    hour: 7,
    assignee: "agent",
    channel: "EMAIL",
    messages: [
      { kind: "PUBLIC_REPLY", by: "agent", afterHours: 0.3, text: "Guten Morgen Frau Weber,\n\nwir haben das Ticket übernommen und schauen uns das Message Log sowie die laufenden Szenarien sofort an. Ich melde mich innerhalb der nächsten Stunde mit einem Zwischenstand." },
      {
        kind: "INTERNAL_NOTE",
        by: "agent",
        afterHours: 0.8,
        html: "<p>Zwei Szenarien schreiben parallel auf ORDR/RDR1: <code>sap.ORDERS.in</code> und der nächtliche Preisabgleich. Seit dem Update läuft der Preisabgleich nicht mehr um 02:00, sondern alle 15 Minuten.</p><pre><code>SELECT r.session_id, r.blocking_session_id, r.wait_type, t.text\nFROM sys.dm_exec_requests r\nCROSS APPLY sys.dm_exec_sql_text(r.sql_handle) t\nWHERE r.blocking_session_id &lt;&gt; 0;</code></pre><p>Vermutung: Scheduler-Einstellung wurde beim B1if-Patch zurückgesetzt.</p>",
      },
    ],
    time: [{ by: "agent", minutes: 35, type: "Support", text: "Analyse B1if Message Log und blockierende Sitzungen" }],
  },
  {
    key: "sl_401",
    org: "nordwind",
    contact: "nordwind_petersen",
    subject: "Service Layer: 401 Unauthorized nach Kennwortwechsel des B1-Benutzers",
    body: "Hallo,\n\nunser Webshop bekommt seit heute 08:15 Uhr vom Service Layer nur noch HTTP 401 zurück:\n\n{\"error\":{\"code\":\"100000027\",\"message\":\"Login failed\"}}\n\nGestern wurde turnusmäßig das Kennwort des Benutzers WEBSHOP geändert. Im Shop ist das neue Kennwort eingetragen.",
    priority: "HIGH",
    category: "Service Layer / DI API",
    tags: ["service-layer", "webshop"],
    createdDaysAgo: 0,
    createdHoursAgo: 5,
    hour: 8,
    assignee: "admin",
    channel: "EMAIL",
    messages: [
      { kind: "PUBLIC_REPLY", by: "admin", afterHours: 0.5, text: "Hallo Herr Petersen,\n\ndanke für die Meldung. Fehler 100000027 deutet darauf hin, dass der Benutzer nach mehreren Fehlversuchen gesperrt wurde – vermutlich hat ein zweiter Dienst noch das alte Kennwort verwendet.\n\nKönnen Sie bitte prüfen, ob der Benutzer WEBSHOP in SAP Business One unter Administration > Definitionen > Allgemein > Benutzer als gesperrt markiert ist?", setStatus: "PENDING" },
      { kind: "CUSTOMER_MESSAGE", by: "admin", afterHours: 2, text: "Der Benutzer war tatsächlich gesperrt. Ich habe ihn entsperrt, nach zehn Minuten war er wieder gesperrt." },
      { kind: "INTERNAL_NOTE", by: "admin", afterHours: 2.4, text: "Der B1if-Job „Lagerbestand an Shop“ meldet sich ebenfalls als WEBSHOP an (altes Kennwort in der SLD-Konfiguration). Das sperrt den Benutzer immer wieder. Kennwort im B1if anpassen und für B1if künftig einen eigenen Benutzer verwenden." },
    ],
    time: [
      { by: "admin", minutes: 25, type: "Support", text: "Analyse Service-Layer-Fehler 100000027, Rückfrage beim Kunden" },
      { by: "admin", minutes: 40, type: "Fernwartung", text: "Prüfung B1if-Anmeldedaten per Fernwartung" },
    ],
  },
  {
    key: "desadv_unh",
    org: "alpenblick",
    contact: "alpenblick_huber",
    subject: "EDI: DESADV wird vom Großhandel mit Syntaxfehler abgelehnt",
    body: "Sehr geehrte Damen und Herren,\n\nunser Großhändler lehnt seit Montag alle Lieferavise ab. Die CONTRL-Rückmeldung nennt einen Fehler im UNH-Segment (Nachrichtentyp-Version). Die Datei von heute Morgen hängt an.\n\nBisher sind 23 Lieferungen betroffen.",
    priority: "HIGH",
    category: "EDI",
    tags: ["edifact", "desadv"],
    createdDaysAgo: 2,
    hour: 10,
    assignee: "agent",
    channel: "EMAIL",
    messages: [
      { kind: "PUBLIC_REPLY", by: "agent", afterHours: 1, text: "Guten Tag Herr Huber,\n\nwir haben die Nachricht geprüft: Im UNH steht DESADV:D:96A:UN:EAN005, der Großhändler erwartet laut aktueller Guideline EAN007. Wurde Ihnen eine neue Partnervereinbarung zugesandt? Falls ja, senden Sie sie uns bitte zu – dann passen wir das Mapping an.", setStatus: "PENDING" },
    ],
    time: [{ by: "agent", minutes: 50, type: "Support", text: "Analyse abgelehnter DESADV, Abgleich mit Partner-Guideline", approve: true }],
  },
  {
    key: "as2_cert",
    org: "mueller",
    contact: "mueller_weber",
    subject: "AS2-Zertifikat eines Partners läuft Ende des Monats ab",
    body: "Hallo zusammen,\n\nwir haben vom Kunden Rheinstahl die Info bekommen, dass deren AS2-Zertifikat Ende des Monats abläuft. Das neue Zertifikat schicken sie in den nächsten Tagen. Bitte den Austausch einplanen.",
    category: "EDI",
    tags: ["as2", "zertifikat"],
    createdDaysAgo: 5,
    hour: 14,
    assignee: "admin",
    channel: "PHONE",
    messages: [{ kind: "PUBLIC_REPLY", by: "admin", afterHours: 3, text: "Hallo Frau Weber,\n\nist eingeplant. Sobald das neue Zertifikat vorliegt, hinterlegen wir es parallel zum alten und stellen zum abgestimmten Termin um. Bitte leiten Sie uns die Datei weiter, sobald sie da ist." }],
    finalStatus: "ON_HOLD",
    followUpInDays: 3,
    followUpNote: "Neues Zertifikat von Rheinstahl eingegangen?",
  },
  {
    key: "op_saldo",
    org: "schmitt",
    contact: "schmitt_schmitt",
    subject: "Bericht „Offene Posten“ zeigt nach Periodenabschluss falschen Saldo",
    body: "Guten Tag,\n\nnach dem Abschluss der Periode September weicht der Saldo im OP-Bericht Debitoren um 1.284,30 EUR vom Sachkonto ab. Vor dem Abschluss hat es noch gestimmt.",
    category: "SAP Business One",
    createdDaysAgo: 0,
    createdHoursAgo: 0.6,
    hour: 11,
    channel: "PHONE",
  },
  {
    key: "hana_memory",
    org: "alpenblick",
    contact: "alpenblick_yilmaz",
    subject: "HANA: Speicherauslastung des Indexservers über 90 %",
    body: "Hallo,\n\nunser Monitoring meldet seit dem Wochenende dauerhaft über 90 % Speicherauslastung auf dem HANA-Server. SAP Business One läuft spürbar langsamer, vor allem beim Öffnen von Belegen.",
    priority: "HIGH",
    category: "SAP HANA",
    tags: ["hana", "performance"],
    createdDaysAgo: 3,
    hour: 9,
    assignee: "admin",
    messages: [
      { kind: "PUBLIC_REPLY", by: "admin", afterHours: 2, text: "Hallo Frau Yılmaz,\n\nwir haben uns die Auslastung angesehen. Den größten Anteil belegen die Tabellen des Änderungsprotokolls (ADOC/ADO1). Wir schlagen vor, die Historie älter als drei Jahre zu archivieren, und bereiten dazu einen Terminvorschlag vor." },
      { kind: "INTERNAL_NOTE", by: "admin", afterHours: 2.2, html: "<p>Größte Column-Store-Tabellen:</p><pre><code>SELECT TOP 10 table_name, ROUND(memory_size_in_total/1024/1024) AS mb\nFROM m_cs_tables\nWHERE schema_name = 'SBO_ALPENBLICK'\nORDER BY memory_size_in_total DESC;</code></pre><p>ADOC 11,2 GB, ADO1 9,8 GB. Delta Merge läuft, hilft aber nicht ausreichend.</p>" },
    ],
    time: [{ by: "admin", minutes: 70, type: "Beratung", text: "Analyse HANA-Speicherverbrauch, Konzept Archivierung Änderungsprotokoll", approve: true }],
  },
  {
    key: "addon_crash",
    org: "hansen",
    contact: "hansen_nielsen",
    subject: "Add-on Etikettendruck stürzt beim Start ab",
    body: "Moin,\n\nseit dem Update auf FP 2305 startet das Etikettendruck-Add-on nicht mehr. Fehlermeldung:\n\nSystem.Runtime.InteropServices.COMException (0x80040154): Klasse nicht registriert\n\nOhne Etiketten können wir keine Ware ausliefern.",
    priority: "HIGH",
    category: "Entwicklung",
    tags: ["add-on", "di-api"],
    createdDaysAgo: 0,
    createdHoursAgo: 4,
    hour: 13,
    assignee: "agent",
    channel: "PHONE",
    messages: [
      { kind: "INTERNAL_NOTE", by: "agent", afterHours: 0.5, text: "Add-on ist gegen die 32-Bit-DI-API kompiliert, nach dem Update ist nur noch die 64-Bit-Variante registriert. Neu kompilieren mit Zielplattform x64 und Installer anpassen." },
      { kind: "PUBLIC_REPLY", by: "agent", afterHours: 1, text: "Moin Herr Nielsen,\n\ndie Ursache ist gefunden: Das Add-on muss für die 64-Bit-Version der DI API neu erstellt werden. Wir liefern Ihnen heute bis 16 Uhr eine angepasste Version. Als Übergang können Sie Etiketten über das Layout „Lieferschein Etikett (Standard)“ drucken." },
    ],
    time: [{ by: "agent", minutes: 90, type: "Entwicklung", text: "Add-on Etikettendruck auf x64 umgestellt, Installer angepasst, Test" }],
  },
  {
    key: "sql_log_full",
    org: "nordwind",
    contact: "nordwind_petersen",
    subject: "SQL Server: Transaktionsprotokoll der SBO-Datenbank läuft voll",
    body: "Hallo,\n\nheute Nacht ist die Belegbuchung mit Fehler 9002 abgebrochen: The transaction log for database 'SBO_NORDWIND' is full due to 'LOG_BACKUP'. Das Laufwerk L: ist zu 98 % belegt.",
    priority: "URGENT",
    category: "SQL Server",
    tags: ["sql-server", "backup"],
    createdDaysAgo: 8,
    hour: 6,
    assignee: "admin",
    messages: [
      { kind: "PUBLIC_REPLY", by: "admin", afterHours: 0.4, text: "Hallo Herr Petersen,\n\nwir sind per Fernwartung auf dem Server. Der Log-Backup-Job ist seit vier Tagen fehlgeschlagen (Zielpfad nicht erreichbar). Wir sichern das Protokoll jetzt manuell und geben den Platz frei." },
      { kind: "PUBLIC_REPLY", by: "admin", afterHours: 1.5, text: "Das Protokoll ist gesichert und wieder bei 4 % Füllstand, Buchungen laufen. Der Backup-Job schreibt jetzt auf das neue NAS-Share. Zusätzlich haben wir eine Warnung eingerichtet, die bei 70 % Füllstand eine E-Mail sendet.", setStatus: "SOLVED" },
    ],
    time: [
      { by: "admin", minutes: 55, type: "Fernwartung", text: "Transaktionsprotokoll gesichert, Backup-Job korrigiert", approve: true },
      { by: "admin", minutes: 20, type: "Support", text: "Füllstandswarnung eingerichtet und dokumentiert", approve: true },
    ],
  },
  {
    key: "oftp2_tls",
    org: "nordwind",
    contact: "nordwind_petersen",
    subject: "OFTP2: Verbindung zum Zulieferer bricht mit TLS-Fehler ab",
    body: "Hallo,\n\nseit heute Morgen kommen keine Abrufe mehr vom Zulieferer an. Im OFTP2-Log steht „TLS handshake failed: certificate unknown“. Auf unserer Seite wurde nichts geändert.",
    priority: "HIGH",
    category: "EDI",
    tags: ["oftp2", "zertifikat"],
    createdDaysAgo: 0,
    createdHoursAgo: 0.4,
    hour: 9,
    channel: "EMAIL",
  },
  {
    key: "invoic_double",
    org: "alpenblick",
    contact: "alpenblick_huber",
    subject: "INVOIC: Rechnungen werden doppelt übertragen",
    body: "Guten Tag,\n\nzwei Großhändler melden, dass sie Rechnungen von gestern doppelt erhalten haben (gleiche Rechnungsnummer, zwei Interchanges). Bitte prüfen Sie das umgehend, bevor heute Abend der nächste Lauf startet.",
    priority: "URGENT",
    category: "EDI",
    tags: ["edifact", "invoic"],
    createdDaysAgo: 0,
    createdHoursAgo: 1.0,
    hour: 8,
    assignee: "admin",
    channel: "PHONE",
    messages: [{ kind: "INTERNAL_NOTE", by: "admin", afterHours: 0.4, text: "Der Exportjob lief gestern zweimal (20:00 regulär und 20:07 manuell angestoßen). Das Kennzeichen „übertragen“ wird erst nach erfolgreicher Quittung gesetzt – der zweite Lauf hat dieselben Belege erneut gezogen. Abhilfe: Sperrkennzeichen beim Start des Laufs setzen." }],
    time: [{ by: "admin", minutes: 30, type: "Support", text: "Analyse doppelter INVOIC-Übertragung im Exportjob" }],
  },
  {
    key: "outlook",
    org: "schmitt",
    contact: "schmitt_schmitt",
    subject: "Outlook-Integration: Angebote lassen sich nicht mehr per E-Mail versenden",
    body: "Hallo,\n\nbeim Klick auf „Per E-Mail senden“ im Angebot passiert nichts mehr. Bis letzte Woche hat es funktioniert.",
    priority: "LOW",
    category: "Microsoft 365 / Azure",
    createdDaysAgo: 12,
    hour: 15,
    assignee: "agent",
    messages: [{ kind: "PUBLIC_REPLY", by: "agent", afterHours: 4, text: "Hallo Frau Schmitt,\n\nnach dem Office-Update war das Outlook-Add-in von SAP Business One deaktiviert. Wir haben es wieder aktiviert und dauerhaft zugelassen. Der Versand funktioniert wieder.", setStatus: "SOLVED" }],
    time: [{ by: "agent", minutes: 20, type: "Fernwartung", text: "Outlook-Add-in reaktiviert", approve: true }],
  },
  {
    key: "mahnlauf",
    org: "schmitt",
    contact: "schmitt_schmitt",
    subject: "Mahnlauf bricht mit Fehler -5002 ab",
    body: "Guten Tag,\n\nder Mahnassistent bricht im letzten Schritt ab: „Interner Fehler (-5002)“. Es betrifft den Lauf für Mahnstufe 2.",
    category: "SAP Business One",
    tags: ["mahnwesen"],
    createdDaysAgo: 20,
    hour: 10,
    assignee: "agent",
    messages: [{ kind: "PUBLIC_REPLY", by: "agent", afterHours: 5, text: "Guten Tag Frau Schmitt,\n\nbei einem Geschäftspartner fehlte die Mahnbedingung. Wir haben sie nachgetragen, der Lauf ist anschließend fehlerfrei durchgelaufen.", setStatus: "SOLVED" }],
    time: [{ by: "agent", minutes: 45, type: "Support", text: "Analyse Mahnlauf, fehlende Mahnbedingung nachgetragen", approve: true }],
    finalStatus: "CLOSED",
  },
  {
    key: "sl_502",
    org: "nordwind",
    contact: "nordwind_petersen",
    subject: "Service Layer: 502 Bad Gateway bei Batch-Requests",
    body: "Hallo,\n\nbei großen $batch-Aufrufen (mehr als 200 Positionen) antwortet der Service Layer mit 502 Bad Gateway. Kleine Aufrufe funktionieren.",
    category: "Service Layer / DI API",
    tags: ["service-layer"],
    createdDaysAgo: 34,
    hour: 11,
    assignee: "admin",
    messages: [{ kind: "PUBLIC_REPLY", by: "admin", afterHours: 6, text: "Hallo Herr Petersen,\n\nder vorgeschaltete nginx hat die Antwort nach 60 Sekunden abgebrochen. Wir haben proxy_read_timeout auf 300 Sekunden erhöht und empfehlen, Batches auf 100 Positionen zu begrenzen.", setStatus: "SOLVED" }],
    time: [{ by: "admin", minutes: 60, type: "Support", text: "Analyse 502 bei Batch-Requests, nginx-Timeout angepasst", approve: true }],
    finalStatus: "CLOSED",
  },
  {
    key: "azure_sync",
    org: "mueller",
    contact: "mueller_weber",
    subject: "Entra ID: Neue Mitarbeiter erhalten keine Microsoft-365-Lizenz",
    body: "Hallo,\n\ndrei neue Kollegen aus der Konstruktion haben seit ihrem Start keine Lizenz bekommen, obwohl sie in der Gruppe „M365-Standard“ sind.",
    priority: "LOW",
    category: "Microsoft 365 / Azure",
    createdDaysAgo: 4,
    hour: 16,
    assignee: "agent",
    messages: [{ kind: "PUBLIC_REPLY", by: "agent", afterHours: 20, text: "Hallo Frau Weber,\n\ndie gruppenbasierte Lizenzierung meldet „Nicht genügend Lizenzen“. Aktuell sind alle 40 Lizenzen vergeben. Sollen wir drei weitere bestellen, oder können Lizenzen ausgeschiedener Mitarbeiter freigegeben werden?", setStatus: "PENDING" }],
  },
  {
    key: "sftp_preislisten",
    org: "alpenblick",
    contact: "alpenblick_yilmaz",
    subject: "SFTP: Abholung der Preislisten schlägt seit dem Serverumzug fehl",
    body: "Hallo,\n\nseit dem Umzug auf den neuen Server holt der nächtliche Job keine Preislisten mehr ab. Fehlermeldung: „Host key verification failed“.",
    category: "EDI",
    tags: ["sftp"],
    createdDaysAgo: 1,
    hour: 8,
    assignee: "agent",
  },
  {
    key: "upgrade",
    org: "hansen",
    contact: "hansen_nielsen",
    subject: "Upgrade auf SAP Business One 10.0 FP 2405 planen",
    body: "Moin,\n\nwir möchten im ersten Quartal auf das aktuelle Feature Package wechseln. Bitte um einen Vorschlag für Ablauf und Aufwand, inklusive Test des Add-ons.",
    priority: "LOW",
    category: "SAP Business One",
    createdDaysAgo: 9,
    hour: 10,
    assignee: "admin",
    messages: [{ kind: "PUBLIC_REPLY", by: "admin", afterHours: 3, text: "Moin Herr Nielsen,\n\ngern. Wir stellen Ihnen bis Ende nächster Woche einen Ablaufplan mit Aufwandsschätzung zusammen: Testsystem, Add-on-Prüfung, Umstellung am Wochenende." }],
    finalStatus: "ON_HOLD",
    followUpInDays: -1,
    followUpNote: "Angebot Upgrade nachfassen",
  },
  {
    key: "udf_serial",
    org: "hansen",
    contact: "hansen_nielsen",
    subject: "Benutzerdefinierte Felder für Seriennummern im Lieferschein",
    body: "Moin,\n\nwir brauchen im Lieferschein zwei zusätzliche Felder je Seriennummer: Prüfdatum und Prüfer. Die Felder sollen auch auf dem Ausdruck erscheinen.",
    category: "Entwicklung",
    tags: ["udf", "layout"],
    createdDaysAgo: 6,
    hour: 9,
    assignee: "agent",
    messages: [{ kind: "PUBLIC_REPLY", by: "agent", afterHours: 26, text: "Moin Herr Nielsen,\n\ndie Felder sind im Testsystem angelegt und im Layout ergänzt. Bitte prüfen Sie den Ausdruck anhand des Lieferscheins 20418 im Testsystem.", setStatus: "PENDING" }],
    time: [{ by: "agent", minutes: 120, type: "Entwicklung", text: "UDFs angelegt, Crystal-Layout Lieferschein erweitert" }],
  },
  {
    key: "inventur",
    org: "mueller",
    contact: "mueller_koch",
    subject: "Lagerbewertung: Negative Bestände nach Inventur",
    body: "Guten Tag,\n\nnach der Inventurbuchung im Lager 02 zeigt der Lagerbestandsbericht bei elf Artikeln negative Bestände. Die Zählliste war korrekt.",
    category: "SAP Business One",
    createdDaysAgo: 1,
    hour: 15,
    channel: "PHONE",
  },
];

async function main() {
  if (env().APP_ENV === "production") throw new Error("Demo-Daten dürfen nicht in einer Produktionsumgebung angelegt werden.");
  if ((await prisma.ticket.count()) > 0) {
    console.log("Es existieren bereits Tickets – Demo-Daten werden nicht erneut angelegt.");
    return;
  }
  await seedBase();

  const admin = await prisma.user.upsert({ where: { email: "admin@demo.xperteer.local" }, update: {}, create: { email: "admin@demo.xperteer.local", name: "Alex Demo", role: "ADMIN" } });
  const agent = await prisma.user.upsert({ where: { email: "agent@demo.xperteer.local" }, update: {}, create: { email: "agent@demo.xperteer.local", name: "Kim Beispiel", role: "AGENT" } });
  const ctxOf = (who: "admin" | "agent"): Ctx => {
    const u = who === "admin" ? admin : agent;
    return { actorType: "USER", user: { id: u.id, email: u.email, name: u.name, role: u.role }, scope: { kind: "all" } };
  };

  const [categories, serviceTypes, slaPolicies] = await Promise.all([prisma.category.findMany(), prisma.serviceType.findMany(), prisma.slaPolicy.findMany()]);
  const categoryId = (name: string) => categories.find((c) => c.name === name)!.id;
  const serviceTypeId = (name: string) => serviceTypes.find((s) => s.name === name)!.id;

  const orgIds = new Map<string, string>();
  const contactIds = new Map<string, string>();
  for (const o of ORGS) {
    const org = await prisma.organization.create({
      data: { name: o.name, customerNumber: o.customerNumber, domains: o.domains, phone: o.phone, address: o.address, technicalNotes: o.technicalNotes, defaultHourlyRateCents: 12000 },
    });
    orgIds.set(o.key, org.id);
    for (const c of o.contacts) {
      const { key, ...data } = c;
      const contact = await prisma.contact.create({ data: { ...data, organizationId: org.id } });
      contactIds.set(key, contact.id);
    }
    if (o.contract) {
      await prisma.supportContract.create({
        data: {
          organizationId: org.id,
          name: o.contract.name,
          contractNumber: o.contract.number,
          validFrom: new Date(Date.UTC(new Date().getUTCFullYear() - 1, 0, 1)),
          slaPolicyId: slaPolicies.find((p) => p.name === o.contract!.sla)?.id,
          hourlyRateCents: o.contract.rate,
          includedMinutes: o.contract.included,
          quotaPeriod: o.contract.period,
          roundingMode: "UP",
          roundingIncrementMinutes: 15,
          isDefault: true,
          rates: { create: [{ serviceTypeId: serviceTypeId("Entwicklung"), hourlyRateCents: o.contract.rate + 1500 }] },
        },
      });
    }
  }

  const created = new Map<string, string>();
  for (const t of [...TICKETS].sort((a, b) => b.createdDaysAgo - a.createdDaysAgo || (b.createdHoursAgo ?? 24 - (b.hour ?? 9)) - (a.createdHoursAgo ?? 24 - (a.hour ?? 9)))) {
    const createdAt = t.createdHoursAgo !== undefined ? new Date(Date.now() - t.createdHoursAgo * HOUR) : ago(t.createdDaysAgo, t.hour ?? 9);
    const creator = ctxOf(t.assignee ?? "admin");
    const ticket = await createTicket(
      creator,
      createTicketSchema.parse({
        subject: t.subject,
        descriptionHtml: textToHtml(t.body),
        organizationId: orgIds.get(t.org)!,
        contactId: t.contact ? contactIds.get(t.contact) : null,
        assigneeId: t.assignee ? (t.assignee === "admin" ? admin.id : agent.id) : null,
        priority: t.priority ?? "NORMAL",
        channel: t.channel ?? "EMAIL",
        categoryId: categoryId(t.category),
        tags: t.tags ?? [],
      }),
      createdAt,
    );
    created.set(t.key, ticket.id);

    for (const m of t.messages ?? []) {
      const at = new Date(Math.min(Date.now() - 60_000, createdAt.getTime() + m.afterHours * HOUR));
      await addComment(ctxOf(m.by), ticket.id, createCommentSchema.parse({ kind: m.kind, bodyHtml: m.html ?? textToHtml(m.text ?? ""), setStatus: m.setStatus }), at);
    }
    for (const e of t.time ?? []) {
      const entry = await createTimeEntry(ctxOf(e.by), { ticketId: ticket.id, serviceTypeId: serviceTypeId(e.type), workDate: dayKey(createdAt), durationMinutes: e.minutes, description: e.text });
      if (e.approve) await setApproval(ctxOf(e.by), [entry.id], true);
    }
    if (t.followUpInDays !== undefined) {
      const followUpAt = new Date(Date.now() + t.followUpInDays * DAY);
      followUpAt.setHours(9, 0, 0, 0);
      await updateTicket(creator, ticket.id, { followUpAt: followUpAt.toISOString(), followUpNote: t.followUpNote ?? null });
    }
    if (t.finalStatus) {
      // Statuswechsel zeitlich nach der letzten Nachricht einordnen (wichtig für SLA-Pausen).
      const lastMessageHours = Math.max(1, ...(t.messages ?? []).map((m) => m.afterHours));
      const at = new Date(Math.min(Date.now() - 30_000, createdAt.getTime() + (lastMessageHours + 0.5) * HOUR));
      await updateTicket(creator, ticket.id, { status: t.finalStatus }, at);
    }
  }

  // Verlauf der letzten 90 Tage für die Auswertung (abschaltbar mit SEED_DEMO_HISTORY=0).
  if (process.env.SEED_DEMO_HISTORY !== "0") {
    const history = await seedDemoHistory({ ctxOf, orgIds, contactIds });
    console.log(`Verlauf für die Auswertung: ${history.tickets} Tickets, ${history.surveys} Umfragen.`);
  }

  // Beispiel für verknüpfte Tickets: beide Zertifikatsthemen hängen zusammen.
  await linkTickets(ctxOf("admin"), created.get("oftp2_tls")!, created.get("as2_cert")!, "RELATES_TO");

  // Regeln und Makros (docs/AUTOMATIONEN.md): dieselben ausgeschalteten Vorschläge wie die Migration – nur, wenn es
  // noch keine Regeln gibt – und zwei geteilte Makros.
  if ((await prisma.automationRule.count()) === 0) {
    const reminder = await prisma.replyTemplate.upsert({
      where: { name: "Erinnerung: Rückmeldung ausstehend" },
      update: {},
      create: {
        name: "Erinnerung: Rückmeldung ausstehend",
        bodyHtml: "<p>Guten Tag,</p><p>wir warten noch auf Ihre Rückmeldung zu diesem Anliegen. Damit wir weiterhelfen können, antworten Sie bitte einfach auf diese E-Mail.</p><p>Hat sich die Angelegenheit inzwischen erledigt, geben Sie uns gern kurz Bescheid – dann schließen wir das Ticket.</p><p>Mit freundlichen Grüßen</p>",
        sortOrder: 900,
      },
    });
    const admin = ctxOf("admin");
    await createRule(admin, ruleSchema.parse({ name: "Dringend bei Systemstillstand", description: "Neue Tickets mit „System steht“, „Systemstillstand“ oder „Produktionsstillstand“ im Betreff erhalten die Priorität „Dringend“ und den Tag „stillstand“.", trigger: "TICKET_CREATED", conditions: { all: [{ field: "subject", op: "contains_any", values: ["System steht", "Systemstillstand", "Produktionsstillstand"] }] }, actions: [{ type: "SET_PRIORITY", priority: "URGENT" }, { type: "ADD_TAGS", tags: ["stillstand"] }] }));
    await createRule(admin, ruleSchema.parse({ name: "Neue Tickets gleichmäßig verteilen", description: "Neue Tickets ohne Bearbeiter gehen an den Mitarbeiter mit den wenigsten offenen Tickets.", trigger: "TICKET_CREATED", conditions: { all: [{ field: "assignee", op: "empty", values: [] }] }, actions: [{ type: "ASSIGN", mode: "LEAST_OPEN", pool: [] }] }));
    await createRule(admin, ruleSchema.parse({ name: "Erinnerung nach 3 Werktagen „Wartet auf Kunde“", description: "Steht ein Ticket seit 3 Werktagen auf „Wartet auf Kunde“, erhält der Ansprechpartner einmalig eine Erinnerung. Der Versand muss zusätzlich freigegeben werden.", trigger: "TIME_ELAPSED", triggerConfig: { time: { kind: "STATUS_SINCE", status: "PENDING", amount: 3, unit: "BUSINESS_DAYS" } }, actions: [{ type: "EMAIL_CUSTOMER", templateId: reminder.id }, { type: "ADD_TAGS", tags: ["erinnert"] }] }));
  }
  if ((await prisma.macro.count()) === 0) {
    const admin = ctxOf("admin");
    await createMacro(admin, macroSchema.parse({ name: "Rückfrage: Screenshot erbeten", description: "Antwort-Entwurf mit der Bitte um einen Screenshot, Status „Wartet auf Kunde“", shared: true, actions: { text: { kind: "PUBLIC_REPLY", bodyHtml: "<p>Guten Tag {{contact.name}},</p><p>damit wir das Verhalten nachvollziehen können, senden Sie uns bitte einen Screenshot der Fehlermeldung und eine kurze Beschreibung der Schritte davor.</p>" }, status: "PENDING", addTags: ["rueckfrage"] } }));
    await createMacro(admin, macroSchema.parse({ name: "Eskalation an Entwicklung", description: "Priorität hoch, Kategorie Entwicklung, interne Notiz als Entwurf", shared: true, actions: { text: { kind: "INTERNAL_NOTE", bodyHtml: "<p>Eskalation an die Entwicklung: </p>" }, priority: "HIGH", setCategory: true, categoryId: categories.find((c) => c.name === "Entwicklung")?.id ?? null, addTags: ["eskalation"] } }));
  }

  // Zeitstempel der Demo-Tickets an den Verlauf angleichen (sonst wären alle „gerade eben“ geändert).
  await prisma.$executeRaw`
    UPDATE "Ticket" t SET "updatedAt" = GREATEST(t."createdAt", COALESCE((SELECT MAX(c."createdAt") FROM "Comment" c WHERE c."ticketId" = t."id"), t."createdAt"))`;

  console.log(`Demo-Daten angelegt: ${ORGS.length} Kunden, ${TICKETS.length} Tickets, Benutzer admin@demo.xperteer.local und agent@demo.xperteer.local.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => disconnectDb());
