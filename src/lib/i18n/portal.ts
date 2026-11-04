import type { SatisfactionRating, TicketPriority } from "@/generated/prisma/enums";
import type { PortalStatus } from "@/lib/labels";
import type { Lang } from "@/lib/language";

/**
 * Texte des Kundenportals auf Deutsch und Englisch (einfaches Wörterbuch, kein Framework). Jeder Text des Portals steht
 * hier; die Komponenten holen sie über `usePortalText()` bzw. auf dem Server über `portalText(lang)`.
 * Deutsch ist die Vorlage: `en` muss jeden Schlüssel von `de` haben (Typprüfung).
 *
 * Sprache: Cookie `sd_portal_lang` (Umschalter im Portal), sonst die Sprache des Ansprechpartners (bzw. die
 * Standardsprache seines Kunden), vor der Anmeldung die Sprache des Browsers.
 */

export const PORTAL_LANG_COOKIE = "sd_portal_lang";

/** Wert des Cookies → Sprache (nur „de“ und „en“ gelten). */
export function parsePortalLang(value: string | null | undefined): Lang | null {
  if (value === "de") return "DE";
  if (value === "en") return "EN";
  return null;
}

/** Bevorzugte Sprache laut `Accept-Language`: Englisch nur, wenn es vor Deutsch steht. */
export function langFromAcceptLanguage(header: string | null | undefined): Lang {
  if (!header) return "DE";
  const ranked = header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().toLowerCase().split(";");
      const q = Number(params.find((p) => p.trim().startsWith("q="))?.split("=")[1] ?? 1);
      return { tag: tag ?? "", q: Number.isFinite(q) ? q : 0, index };
    })
    .sort((a, b) => b.q - a.q || a.index - b.index);
  for (const r of ranked) {
    if (r.tag.startsWith("de")) return "DE";
    if (r.tag.startsWith("en")) return "EN";
  }
  return "DE";
}

/** Sprache des Portals: Wahl im Portal (Cookie) → Sprache des Ansprechpartners → Browser. */
export function resolvePortalLang(input: { cookie?: string | null; contact?: Lang | null; acceptLanguage?: string | null }): Lang {
  return parsePortalLang(input.cookie) ?? input.contact ?? langFromAcceptLanguage(input.acceptLanguage);
}

const de = {
  meta: { title: "xperteer Kundenportal", description: "Tickets beim xperteer Support eröffnen und verfolgen", myTickets: "Meine Tickets", newTicket: "Neues Ticket", knowledge: "Wissen", login: "Anmelden", survey: "Ihre Bewertung" },
  shell: {
    home: "xperteer Kundenportal – Startseite",
    portal: "Kundenportal",
    mainNav: "Hauptnavigation",
    myTickets: "Meine Tickets",
    knowledge: "Wissen",
    account: "Konto und Navigation",
    logout: "Abmelden",
    light: "Helle Darstellung",
    dark: "Dunkle Darstellung",
    language: "Sprache",
    switchTo: "English",
    switchToTitle: "Switch to English",
    footerCompany: "xperteer GmbH",
    footerHelp: "Fragen zum Kundenportal? Ihr Ansprechpartner bei xperteer hilft gern weiter.",
  },
  status: { received: "Eingegangen", in_progress: "In Bearbeitung", waiting_for_you: "Wartet auf Ihre Rückmeldung", solved: "Gelöst", closed: "Abgeschlossen" } satisfies Record<PortalStatus, string>,
  priority: { LOW: "Kann warten", NORMAL: "Normal", HIGH: "Beeinträchtigt unsere Arbeit", URGENT: "Betrieb steht still" } satisfies Record<TicketPriority, string>,
  list: {
    greeting: (hour: number): string => (hour < 11 ? "Guten Morgen" : hour < 18 ? "Guten Tag" : "Guten Abend"),
    waiting: (n: number) => (n === 1 ? "Ein Ticket wartet auf Ihre Rückmeldung." : `${n} Tickets warten auf Ihre Rückmeldung.`),
    company: (org: string) => `Hier sehen Sie alle Tickets von ${org}.`,
    own: "Hier sehen Sie Ihre Tickets beim xperteer Support.",
    newTicket: "Neues Ticket",
    filter: "Tickets filtern",
    open: "Offen",
    done: "Erledigt",
    all: "Alle",
    search: "Tickets durchsuchen",
    searchPlaceholder: "Betreff oder Ticketnummer",
    tickets: "Tickets",
    openedOn: (date: string) => `, eröffnet am ${date}`,
    openedBy: (name: string) => ` von ${name}`,
    lastActivity: (date: string) => `Letzte Aktivität: ${date}`,
    noneFound: "Keine Tickets gefunden.",
    noneOpen: "Keine offenen Tickets.",
    none: "Noch keine Tickets.",
    noneFoundHint: "Versuchen Sie einen anderen Suchbegriff oder die Ticketnummer.",
    noneHint: "Wenn Sie etwas brauchen, eröffnen Sie ein Ticket – wir melden uns.",
    range: (from: number, to: number, total: number) => `${from}–${to} von ${total}`,
    previous: "Zurück",
    next: "Weiter",
  },
  detail: {
    attachments: "Anhänge",
    you: "Sie",
    support: "xperteer Support",
    replySent: "Antwort gesendet",
    reply: "Antworten",
    reopenHint: "Ist doch noch etwas offen? Schreiben Sie einfach – das Ticket wird dann wieder bearbeitet.",
    replyPlaceholder: "Ihre Nachricht an den xperteer Support",
    sending: "Wird gesendet …",
    send: "Antwort senden",
    solvedToast: "Danke! Das Ticket ist als gelöst markiert.",
    opened: "Eröffnet",
    lastActivity: "Letzte Aktivität",
    openedBy: "Eröffnet von",
    yourUrgency: "Ihre Dringlichkeit",
    expected: (when: string) => `Wir melden uns voraussichtlich bis ${when} Uhr.`,
    usually: (duration: string, hours: string | null) => `In der Regel antworten wir innerhalb von ${duration}${hours ? ` (${hours})` : ""}.`,
    doneQuestion: "Hat sich Ihr Anliegen erledigt? Dann sagen Sie uns Bescheid.",
    solveTitle: "Problem gelöst?",
    solveDescription: "Das Ticket wird als gelöst markiert. Sollte doch noch etwas sein, antworten Sie einfach – dann bearbeiten wir es weiter.",
    solveConfirm: "Ja, Problem gelöst",
    cancel: "Abbrechen",
    solve: "Problem gelöst",
    back: "Meine Tickets",
    notFound: "Ticket nicht gefunden",
    notFoundHint: "Dieses Ticket gibt es nicht oder Sie haben keinen Zugriff darauf.",
    ticket: (n: number) => `Ticket #${n}`,
    remoteRegion: "Fernwartung",
    remoteTitle: "Fernwartung bereit",
    remoteText: "Der Support hat eine Fernwartung für dieses Ticket vorbereitet. Klicken Sie auf den Knopf – TeamViewer QuickSupport startet bzw. wird heruntergeladen und verbindet sich automatisch. Sie sehen jederzeit, was wir tun, und können die Sitzung selbst beenden.",
    remoteButton: "Fernwartung starten",
    surveyRegion: "Ihre Bewertung",
    surveyIntro: "Kurze Umfrage zu diesem Ticket – freiwillig",
    timeline: "Verlauf",
    closedBefore: "Dieses Ticket ist abgeschlossen. Für ein neues Anliegen",
    closedLink: "eröffnen Sie bitte ein neues Ticket",
    closedAfter: ".",
  },
  create: {
    back: "Meine Tickets",
    title: "Neues Ticket",
    subtitle: "Beschreiben Sie Ihr Anliegen möglichst genau – Fehlermeldungen, betroffene Systeme, seit wann es auftritt. Screenshots helfen.",
    subject: "Betreff",
    subjectPlaceholder: "z. B. Druck von Lieferscheinen bricht ab",
    description: "Beschreibung",
    urgency: "Wie dringend ist es?",
    urgencyHint: "Ihre Einschätzung hilft uns bei der Einordnung.",
    attachments: "Anhänge",
    creating: "Wird eröffnet …",
    create: "Ticket eröffnen",
    cancel: "Abbrechen",
    created: (n: number) => `Ticket #${n} eröffnet – wir melden uns.`,
  },
  files: { attach: "Dateien anhängen", chosen: "Gewählte Dateien", remove: (name: string) => `${name} entfernen`, add: "Datei anhängen" },
  knowledge: {
    title: "Wissen",
    subtitle: "Anleitungen und Lösungen des xperteer Supports – vielleicht ist Ihre Frage schon beantwortet.",
    search: "Wissensartikel durchsuchen",
    searchPlaceholder: "Wonach suchen Sie?",
    forYourCompany: "Für Ihr Unternehmen",
    allCategories: "Alle",
    otherCategory: "Weitere Artikel",
    categories: "Kategorien",
    noneFound: "Dazu haben wir noch keinen Artikel.",
    none: "Noch keine Artikel veröffentlicht.",
    askUs: "Fragen Sie uns direkt:",
    newTicket: "neues Ticket eröffnen",
    back: "Wissen",
    notFound: "Artikel nicht gefunden",
    updated: (date: string) => `Aktualisiert am ${date}`,
    forYourCompanySuffix: " · für Ihr Unternehmen",
  },
  survey: {
    rating: { SATISFIED: "Zufrieden", NEUTRAL: "Neutral", UNSATISFIED: "Unzufrieden" } satisfies Record<SatisfactionRating, string>,
    chooseRating: "Bitte wählen Sie eine Bewertung.",
    saveFailed: "Die Bewertung konnte nicht gespeichert werden.",
    expired: "Diese Umfrage ist abgelaufen. Vielen Dank für Ihr Interesse – bei Fragen melden Sie sich gern jederzeit beim Support.",
    thanks: "Vielen Dank für Ihre Bewertung!",
    saved: "Ihre Bewertung ist gespeichert.",
    youSaid: "Sie haben angegeben:",
    changeUntil: (date: string) => `Sie können Ihre Bewertung bis zum ${date} ändern.`,
    change: "Bewertung ändern",
    question: "Wie zufrieden sind Sie mit der Lösung?",
    comment: "Möchten Sie uns noch etwas mitteilen?",
    optional: "(freiwillig)",
    commentPlaceholder: "Was war gut, was können wir besser machen?",
    sending: "Wird gesendet …",
    submit: "Bewertung senden",
    cancel: "Abbrechen",
    pageTitle: "Wie war unser Support?",
    yourRequest: "Ihr Anliegen",
    invalidTitle: "Dieser Link ist nicht gültig.",
    invalidText: "Bitte verwenden Sie den Link aus der E-Mail unverändert. Bei Fragen erreichen Sie den xperteer Support wie gewohnt per E-Mail oder Telefon.",
    privacy: "Gespeichert werden nur Ihre Bewertung und Ihr freiwilliger Kommentar – sie helfen uns, besser zu werden, und sind nur für das Support-Team sichtbar. xperteer GmbH",
  },
  login: {
    errors: {
      no_access: "Kein Zugang – bitte wenden Sie sich an xperteer. Wir schalten Ihr Konto gern für das Kundenportal frei.",
      personal_account: "Bitte melden Sie sich mit Ihrem Geschäftskonto (Microsoft 365) an. Private Microsoft-Konten werden nicht unterstützt.",
      consent_required: "Ihr Unternehmen muss der Anmeldung beim xperteer Kundenportal einmalig zustimmen. Bitte wenden Sie sich an Ihre IT – oder an xperteer, wir helfen dabei.",
      flow_expired: "Die Anmeldung ist abgelaufen. Bitte versuchen Sie es erneut.",
      provider_error: "Die Anmeldung bei Microsoft hat nicht geklappt. Bitte versuchen Sie es erneut.",
      rate_limited: "Zu viele Anmeldeversuche. Bitte warten Sie einige Minuten.",
      not_configured: "Die Anmeldung ist noch nicht eingerichtet. Bitte wenden Sie sich an xperteer.",
    } as Record<string, string>,
    headline: "Ihr direkter Draht zum xperteer Support",
    subline: "Tickets eröffnen, Antworten lesen, Lösungen nachschlagen – mit Ihrem Microsoft-Geschäftskonto oder per E-Mail.",
    footer: "xperteer GmbH · Kundenportal",
    title: "Anmelden",
    hint: "Mit Ihrem Microsoft-365-Konto oder mit einem Anmeldelink per E-Mail – ganz ohne Microsoft-Konto.",
    microsoft: "Mit Microsoft anmelden",
    notConfigured: "Die Anmeldung über Microsoft ist in dieser Umgebung nicht eingerichtet (docs/PORTAL.md).",
    noAccess: "Noch kein Zugang? Ihr Ansprechpartner bei xperteer schaltet Sie frei.",
    or: "oder",
    emailLabel: "E-Mail-Adresse",
    emailPlaceholder: "name@firma.de",
    emailSubmit: "Anmeldelink per E-Mail senden",
    emailSending: "Wird gesendet …",
    emailSentTitle: "Bitte prüfen Sie Ihr Postfach",
    emailSent: (email: string) => `Falls ${email} für das Kundenportal freigeschaltet ist, haben wir Ihnen soeben eine E-Mail mit einem Anmeldelink und einem Code gesendet. Sie ist 15 Minuten gültig.`,
    codeLabel: "Code aus der E-Mail",
    codeSubmit: "Anmelden",
    codeChecking: "Wird geprüft …",
    otherAddress: "Andere Adresse verwenden",
    resend: "Neue E-Mail anfordern",
    linkTitle: "Anmeldung bestätigen",
    linkText: "Klicken Sie auf „Jetzt anmelden“, um sich im xperteer Kundenportal anzumelden.",
    linkSubmit: "Jetzt anmelden",
    linkMissing: "Der Link ist unvollständig. Bitte öffnen Sie ihn direkt aus der E-Mail oder fordern Sie eine neue an.",
    backToLogin: "Zur Anmeldung",
    devTitle: "Entwicklungs-Anmeldung (nur Test)",
    devEmail: "E-Mail-Adresse (Test-Anmeldung)",
    devPlaceholder: "E-Mail des Ansprechpartners",
    devSubmit: "Anmelden",
    devFailed: "Anmeldung fehlgeschlagen.",
  },
};

export type PortalText = typeof de;

const en: PortalText = {
  meta: { title: "xperteer Customer Portal", description: "Open and track tickets with xperteer Support", myTickets: "My tickets", newTicket: "New ticket", knowledge: "Knowledge base", login: "Sign in", survey: "Your rating" },
  shell: {
    home: "xperteer Customer Portal – home",
    portal: "Customer Portal",
    mainNav: "Main navigation",
    myTickets: "My tickets",
    knowledge: "Knowledge base",
    account: "Account and navigation",
    logout: "Sign out",
    light: "Light mode",
    dark: "Dark mode",
    language: "Language",
    switchTo: "Deutsch",
    switchToTitle: "Auf Deutsch umschalten",
    footerCompany: "xperteer GmbH",
    footerHelp: "Questions about the customer portal? Your contact at xperteer is happy to help.",
  },
  status: { received: "Received", in_progress: "In progress", waiting_for_you: "Waiting for your reply", solved: "Solved", closed: "Closed" },
  priority: { LOW: "Can wait", NORMAL: "Normal", HIGH: "Affects our work", URGENT: "Operations at a standstill" },
  list: {
    greeting: (hour: number) => (hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"),
    waiting: (n: number) => (n === 1 ? "One ticket is waiting for your reply." : `${n} tickets are waiting for your reply.`),
    company: (org: string) => `Here you can see all tickets of ${org}.`,
    own: "Here you can see your tickets with xperteer Support.",
    newTicket: "New ticket",
    filter: "Filter tickets",
    open: "Open",
    done: "Done",
    all: "All",
    search: "Search tickets",
    searchPlaceholder: "Subject or ticket number",
    tickets: "Tickets",
    openedOn: (date: string) => `, opened on ${date}`,
    openedBy: (name: string) => ` by ${name}`,
    lastActivity: (date: string) => `Last activity: ${date}`,
    noneFound: "No tickets found.",
    noneOpen: "No open tickets.",
    none: "No tickets yet.",
    noneFoundHint: "Try a different search term or the ticket number.",
    noneHint: "If you need anything, open a ticket – we will get back to you.",
    range: (from: number, to: number, total: number) => `${from}–${to} of ${total}`,
    previous: "Previous",
    next: "Next",
  },
  detail: {
    attachments: "Attachments",
    you: "You",
    support: "xperteer Support",
    replySent: "Reply sent",
    reply: "Reply",
    reopenHint: "Is something still open? Just write to us – we will continue working on the ticket.",
    replyPlaceholder: "Your message to xperteer Support",
    sending: "Sending …",
    send: "Send reply",
    solvedToast: "Thank you! The ticket has been marked as solved.",
    opened: "Opened",
    lastActivity: "Last activity",
    openedBy: "Opened by",
    yourUrgency: "Your urgency",
    expected: (when: string) => `We expect to get back to you by ${when}.`,
    usually: (duration: string, hours: string | null) => `We usually respond within ${duration}${hours ? ` (${hours})` : ""}.`,
    doneQuestion: "Has your request been resolved? Then let us know.",
    solveTitle: "Problem solved?",
    solveDescription: "The ticket will be marked as solved. If anything else comes up, simply reply – we will continue working on it.",
    solveConfirm: "Yes, problem solved",
    cancel: "Cancel",
    solve: "Problem solved",
    back: "My tickets",
    notFound: "Ticket not found",
    notFoundHint: "This ticket does not exist or you do not have access to it.",
    ticket: (n: number) => `Ticket #${n}`,
    remoteRegion: "Remote support",
    remoteTitle: "Remote support ready",
    remoteText: "Our support team has prepared a remote support session for this ticket. Click the button – TeamViewer QuickSupport will start (or download) and connect automatically. You can see everything we do and end the session at any time.",
    remoteButton: "Start remote support",
    surveyRegion: "Your rating",
    surveyIntro: "Short survey about this ticket – voluntary",
    timeline: "History",
    closedBefore: "This ticket is closed. For a new request, please",
    closedLink: "open a new ticket",
    closedAfter: ".",
  },
  create: {
    back: "My tickets",
    title: "New ticket",
    subtitle: "Describe your request as precisely as possible – error messages, affected systems, since when it occurs. Screenshots help.",
    subject: "Subject",
    subjectPlaceholder: "e.g. Printing delivery notes aborts",
    description: "Description",
    urgency: "How urgent is it?",
    urgencyHint: "Your assessment helps us to prioritise.",
    attachments: "Attachments",
    creating: "Opening …",
    create: "Open ticket",
    cancel: "Cancel",
    created: (n: number) => `Ticket #${n} opened – we will get back to you.`,
  },
  files: { attach: "Attach files", chosen: "Selected files", remove: (name: string) => `Remove ${name}`, add: "Attach file" },
  knowledge: {
    title: "Knowledge base",
    subtitle: "Guides and solutions from xperteer Support – maybe your question has already been answered.",
    search: "Search knowledge articles",
    searchPlaceholder: "What are you looking for?",
    forYourCompany: "For your company",
    allCategories: "All",
    otherCategory: "More articles",
    categories: "Categories",
    noneFound: "We do not have an article on this yet.",
    none: "No articles published yet.",
    askUs: "Ask us directly:",
    newTicket: "open a new ticket",
    back: "Knowledge base",
    notFound: "Article not found",
    updated: (date: string) => `Updated on ${date}`,
    forYourCompanySuffix: " · for your company",
  },
  survey: {
    rating: { SATISFIED: "Satisfied", NEUTRAL: "Neutral", UNSATISFIED: "Dissatisfied" },
    chooseRating: "Please choose a rating.",
    saveFailed: "The rating could not be saved.",
    expired: "This survey has expired. Thank you for your interest – if you have any questions, feel free to contact support at any time.",
    thanks: "Thank you for your rating!",
    saved: "Your rating has been saved.",
    youSaid: "You said:",
    changeUntil: (date: string) => `You can change your rating until ${date}.`,
    change: "Change rating",
    question: "How satisfied are you with the solution?",
    comment: "Is there anything else you would like to tell us?",
    optional: "(optional)",
    commentPlaceholder: "What was good, what can we do better?",
    sending: "Sending …",
    submit: "Submit rating",
    cancel: "Cancel",
    pageTitle: "How was our support?",
    yourRequest: "Your request",
    invalidTitle: "This link is not valid.",
    invalidText: "Please use the link from the email unchanged. If you have questions, you can reach xperteer Support by email or phone as usual.",
    privacy: "Only your rating and your optional comment are stored – they help us improve and are visible to the support team only. xperteer GmbH",
  },
  login: {
    errors: {
      no_access: "No access – please contact xperteer. We will be happy to enable your account for the customer portal.",
      personal_account: "Please sign in with your work account (Microsoft 365). Personal Microsoft accounts are not supported.",
      consent_required: "Your company needs to approve sign-in to the xperteer customer portal once. Please contact your IT department – or xperteer, we will help.",
      flow_expired: "The sign-in has expired. Please try again.",
      provider_error: "Signing in with Microsoft did not work. Please try again.",
      rate_limited: "Too many sign-in attempts. Please wait a few minutes.",
      not_configured: "Sign-in has not been set up yet. Please contact xperteer.",
    },
    headline: "Your direct line to xperteer Support",
    subline: "Open tickets, read replies, look up solutions – with your Microsoft work account or by email.",
    footer: "xperteer GmbH · Customer Portal",
    title: "Sign in",
    hint: "With your Microsoft 365 account or with a sign-in link by email – no Microsoft account needed.",
    microsoft: "Sign in with Microsoft",
    notConfigured: "Sign-in with Microsoft is not set up in this environment (docs/PORTAL.md).",
    noAccess: "No access yet? Your contact at xperteer will enable it for you.",
    or: "or",
    emailLabel: "Email address",
    emailPlaceholder: "name@company.com",
    emailSubmit: "Email me a sign-in link",
    emailSending: "Sending …",
    emailSentTitle: "Please check your inbox",
    emailSent: (email: string) => `If ${email} is enabled for the customer portal, we have just sent you an email with a sign-in link and a code. It is valid for 15 minutes.`,
    codeLabel: "Code from the email",
    codeSubmit: "Sign in",
    codeChecking: "Checking …",
    otherAddress: "Use a different address",
    resend: "Send a new email",
    linkTitle: "Confirm sign-in",
    linkText: "Click “Sign in now” to sign in to the xperteer Customer Portal.",
    linkSubmit: "Sign in now",
    linkMissing: "The link is incomplete. Please open it directly from the email or request a new one.",
    backToLogin: "Back to sign-in",
    devTitle: "Development sign-in (test only)",
    devEmail: "Email address (test sign-in)",
    devPlaceholder: "Email of the contact",
    devSubmit: "Sign in",
    devFailed: "Sign-in failed.",
  },
};

const TEXTS: Record<Lang, PortalText> = { DE: de, EN: en };

export function portalText(lang: Lang): PortalText {
  return TEXTS[lang];
}

// ───────────────────────────── Formate ─────────────────────────────

const LOCALE: Record<Lang, string> = { DE: "de-DE", EN: "en-GB" };

/** Datums-, Zeit- und Größenformate des Portals in der gewählten Sprache (Zeitzone des Browsers). */
export function portalFormat(lang: Lang) {
  const locale = LOCALE[lang];
  const date = new Intl.DateTimeFormat(locale, { day: "2-digit", month: lang === "EN" ? "short" : "2-digit", year: "numeric" });
  const dateTime = new Intl.DateTimeFormat(locale, { day: "2-digit", month: lang === "EN" ? "short" : "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const longDay = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" });
  const toDate = (v: string | Date | null | undefined) => (v ? new Date(v) : null);
  const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  return {
    date: (v: string | Date | null | undefined) => {
      const d = toDate(v);
      return d ? date.format(d) : "–";
    },
    dateTime: (v: string | Date | null | undefined) => {
      const d = toDate(v);
      return d ? dateTime.format(d).replace(lang === "DE" ? "," : "\u0000", "") : "–";
    },
    longDay: (v: string | Date) => longDay.format(new Date(v)),
    relative: (v: string | Date | null | undefined, now: Date = new Date()) => {
      const d = toDate(v);
      if (!d) return "–";
      const diffMin = Math.round((now.getTime() - d.getTime()) / 60_000);
      const en = lang === "EN";
      if (diffMin >= 0 && diffMin < 1) return en ? "just now" : "gerade eben";
      if (diffMin >= 0 && diffMin < 60) return en ? `${diffMin} min ago` : `vor ${diffMin} Min.`;
      if (dayKey(d) === dayKey(now)) return `${en ? "today" : "heute"} ${time.format(d)}`;
      if (dayKey(d) === dayKey(new Date(now.getTime() - 86_400_000))) return `${en ? "yesterday" : "gestern"} ${time.format(d)}`;
      return date.format(d);
    },
    bytes: (bytes: number) => {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
      const mb = (bytes / 1024 / 1024).toFixed(1);
      return `${lang === "DE" ? mb.replace(".", ",") : mb} MB`;
    },
    /** Stunde in deutscher Zeit (Begrüßung). */
    berlinHour: (now: Date = new Date()) => Number(new Intl.DateTimeFormat("de-DE", { hour: "numeric", hourCycle: "h23", timeZone: "Europe/Berlin" }).format(now)),
  };
}
export type PortalFormat = ReturnType<typeof portalFormat>;
