import { prisma } from "@/lib/db";
import { resetEnvCache } from "@/lib/env";
import { resetGraphTokenCache } from "@/modules/mail/graph";
import { createCommentSchema, createTicketSchema } from "@/modules/tickets/schemas";
import { FakeGraph } from "../support/fake-graph";
import { html, type Fixtures } from "./helpers";

const MAIL_ENV_KEYS = ["MAIL_MAILBOX", "MAIL_GRAPH_TENANT_ID", "MAIL_GRAPH_CLIENT_ID", "MAIL_GRAPH_CLIENT_SECRET", "MAIL_GRAPH_BASE_URL", "MAIL_LOGIN_BASE_URL", "MAIL_MAX_ATTACHMENTS_MB", "MAIL_TICKET_TAG", "MAIL_SYNC_INTERVAL_SECONDS"];

/** Startet den Graph-Nachbau und richtet die Anwendung darauf aus. */
export async function startFakeGraph(): Promise<FakeGraph> {
  const fake = new FakeGraph();
  await fake.start();
  pointAppAtFakeGraph(fake);
  return fake;
}

export function pointAppAtFakeGraph(fake: FakeGraph, extra: Record<string, string> = {}): void {
  for (const key of MAIL_ENV_KEYS) delete process.env[key];
  Object.assign(process.env, fake.env(), extra);
  resetEnvCache();
  resetGraphTokenCache();
}

/** Schaltet die E-Mail-Anbindung wieder aus (Zustand der übrigen Tests). */
export function disableMail(): void {
  for (const key of MAIL_ENV_KEYS) delete process.env[key];
  resetEnvCache();
  resetGraphTokenCache();
}

export async function stopFakeGraph(fake: FakeGraph | undefined): Promise<void> {
  disableMail();
  await fake?.stop();
}

/** Postfach-Zeile mit einem Startzeitpunkt in der Vergangenheit, damit zugestellte Testnachrichten übernommen werden. */
export async function createMailbox(fake: FakeGraph, overrides: { syncFromAt?: Date; signatureHtml?: string | null } = {}) {
  return prisma.mailbox.create({ data: { address: fake.mailbox, syncFromAt: overrides.syncFromAt ?? new Date(Date.now() - 3_600_000), signatureHtml: overrides.signatureHtml ?? null } });
}

export const ticketInput = (f: Fixtures, overrides: object = {}) => createTicketSchema.parse({ subject: "Lieferscheindruck verschoben", descriptionHtml: html("Das Layout ist seit dem Update verschoben."), organizationId: f.orgA.id, contactId: f.contactA.id, ...overrides });

export const publicReply = (text: string, email?: { to: string[]; cc?: string[] }, extra: object = {}) =>
  createCommentSchema.parse({ kind: "PUBLIC_REPLY", bodyHtml: html(text), ...(email ? { email: { send: true, to: email.to, cc: email.cc ?? [] } } : {}), ...extra });

// Kleinstes gültiges PNG (1×1 Pixel)
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

export const mailMessages = () => prisma.mailMessage.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
export const notificationsOf = (userId: string) => prisma.notification.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
