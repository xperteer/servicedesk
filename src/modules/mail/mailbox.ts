import type { Mailbox } from "@/generated/prisma/client";
import { prisma, type Db } from "@/lib/db";
import { env, type MailConfig } from "@/lib/env";
import { MailDisabledError } from "@/lib/errors";
import { GraphMailClient } from "./graph";

/** Konfiguration der E-Mail-Anbindung oder `null`, wenn sie ausgeschaltet ist. */
export function mailConfig(): MailConfig | null {
  return env().mail;
}

export function requireMailConfig(): MailConfig {
  const config = mailConfig();
  if (!config) throw new MailDisabledError();
  return config;
}

export function graphClient(config: MailConfig = requireMailConfig()): GraphMailClient {
  return new GraphMailClient(config);
}

/**
 * Stellt die Postfach-Zeile für `MAIL_MAILBOX` sicher. Beim ersten Anlegen wird `syncFromAt` auf „jetzt“
 * gesetzt: Ältere Nachrichten des Postfachs werden nie importiert.
 */
export async function ensureMailbox(db: Db = prisma, now = new Date()): Promise<Mailbox> {
  const { mailbox: address } = requireMailConfig();
  const existing = await db.mailbox.findUnique({ where: { address } });
  if (existing) return existing;
  // Auf die volle Sekunde abgerundet: Graph liefert Eingangszeiten sekundengenau, und eine Nachricht aus der
  // Sekunde des Anlegens soll nicht verloren gehen.
  const syncFromAt = new Date(Math.floor(now.getTime() / 1000) * 1000);
  // Gleichzeitiges Anlegen durch Web und Worker: `upsert` mit leerem Update ist idempotent.
  return db.mailbox.upsert({ where: { address }, create: { address, syncFromAt }, update: {} });
}

/** Meldung, wenn ein Administrator die Anbindung pausiert hat (`Mailbox.isActive = false`). */
export const MAIL_PAUSED_MESSAGE = "Die E-Mail-Anbindung ist pausiert. Solange ein Administrator sie nicht wieder einschaltet, werden keine E-Mails abgerufen oder gesendet.";

/** Das konfigurierte Postfach, falls seine Zeile bereits existiert (ohne Seiteneffekt). */
export async function findConfiguredMailbox(db: Db = prisma): Promise<Mailbox | null> {
  const config = mailConfig();
  return config ? db.mailbox.findUnique({ where: { address: config.mailbox } }) : null;
}
