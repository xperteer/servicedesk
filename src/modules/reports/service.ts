import { Prisma } from "@/generated/prisma/client";
import type { Ctx } from "@/lib/context";
import { prisma } from "@/lib/db";
import { ACTIVE_STATUSES } from "@/lib/labels";
import { assertCan } from "@/modules/auth/permissions";
import { organizationLogoUrl } from "@/modules/logos/service";
import { contractsWithQuota, quotaUsages, reachedThresholds } from "@/modules/time/quota-alerts";
import { bucketRanges, previousPeriod, resolvePeriod, share, type ResolvedPeriod } from "./period";
import type { ReportQuery } from "./schemas";

/**
 * Auswertung (docs/AUSWERTUNG.md): Kennzahlen, Verläufe und Tabellen über Tickets, Zeitbuchungen, Umfragen und
 * KI-Analysen. Alles wird in SQL aggregiert (Median und P90 mit `percentile_cont`), immer innerhalb des Kundenumfangs
 * des Aufrufers – die Kundentrennung steht in jeder Abfrage selbst, nicht erst in der Ausgabe. Tickets im Papierkorb und
 * zusammengeführte Quelltickets zählen nie mit.
 */

type Sql = Prisma.Sql;
const ACTIVE = Prisma.join(ACTIVE_STATUSES.map((s) => Prisma.sql`${s}`));

/** Wirksame Kundenauswahl: Filter ∩ Kundenumfang. `null` = alle Kunden (nur bei vollem Umfang ohne Filter). */
export function effectiveOrganizationIds(ctx: Ctx, filter: string[] | undefined): string[] | null {
  if (ctx.scope.kind === "all") return filter?.length ? filter : null;
  const allowed = ctx.scope.organizationIds;
  return filter?.length ? filter.filter((id) => allowed.includes(id)) : allowed;
}

type Filters = { orgIds: string[] | null; assignee?: string[]; categoryId?: string[]; channel?: string[] };

/** „ids“ plus Sonderwert „none“ → Bedingung auf eine Spalte. */
function idsOrNone(column: Sql, values: string[] | undefined): Sql | null {
  if (!values?.length) return null;
  const ids = values.filter((v) => v !== "none");
  const parts: Sql[] = [];
  if (ids.length) parts.push(Prisma.sql`${column} = ANY(${ids}::text[])`);
  if (values.includes("none")) parts.push(Prisma.sql`${column} IS NULL`);
  return Prisma.sql`(${Prisma.join(parts, " OR ")})`;
}

/** Grundbedingung für Tickets (Alias `t`): Kundenumfang, Filter, ohne Papierkorb und zusammengeführte Quelltickets. */
function ticketBase(f: Filters): Sql {
  const parts: Sql[] = [Prisma.sql`t."deletedAt" IS NULL`, Prisma.sql`t."mergedIntoId" IS NULL`];
  if (f.orgIds) parts.push(Prisma.sql`t."organizationId" = ANY(${f.orgIds}::text[])`);
  const assignee = idsOrNone(Prisma.sql`t."assigneeId"`, f.assignee);
  if (assignee) parts.push(assignee);
  const category = idsOrNone(Prisma.sql`t."categoryId"`, f.categoryId);
  if (category) parts.push(category);
  if (f.channel?.length) parts.push(Prisma.sql`t."channel"::text = ANY(${f.channel}::text[])`);
  return Prisma.join(parts, " AND ");
}

/** Grundbedingung für Zeitbuchungen (Alias `te`, Ticket `t`): Kunde der Buchung, Mitarbeiter der Buchung, Kategorie und Kanal des Tickets. */
function entryBase(f: Filters, p: { fromDay: string; toDay: string }): Sql {
  const parts: Sql[] = [Prisma.sql`te."workDate" >= ${p.fromDay}::date`, Prisma.sql`te."workDate" <= ${p.toDay}::date`];
  if (f.orgIds) parts.push(Prisma.sql`te."organizationId" = ANY(${f.orgIds}::text[])`);
  const users = f.assignee?.filter((a) => a !== "none");
  if (f.assignee?.length) parts.push(users?.length ? Prisma.sql`te."userId" = ANY(${users}::text[])` : Prisma.sql`FALSE`);
  const category = idsOrNone(Prisma.sql`t."categoryId"`, f.categoryId);
  if (category) parts.push(category);
  if (f.channel?.length) parts.push(Prisma.sql`t."channel"::text = ANY(${f.channel}::text[])`);
  return Prisma.join(parts, " AND ");
}

const between = (column: Sql, from: Date, to: Date) => Prisma.sql`(${column} >= ${from}::timestamp AND ${column} < ${to}::timestamp)`;
const num = (v: bigint | number | null | undefined) => (v === null || v === undefined ? 0 : Number(v));
const minutes = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(Number(v)));

// ───────────────────────────── Kennzahlen ─────────────────────────────

type KpiRow = {
  created: bigint;
  solved: bigint;
  reopened: bigint;
  open_now: bigint;
  frt_p50: number | null;
  frt_p90: number | null;
  frt_n: bigint;
  res_p50: number | null;
  res_p90: number | null;
  res_n: bigint;
  fr_met: bigint;
  fr_breached: bigint;
  res_met: bigint;
  res_breached: bigint;
};

async function ticketKpis(f: Filters, from: Date, to: Date, now: Date) {
  const created = between(Prisma.sql`t."createdAt"`, from, to);
  const solved = between(Prisma.sql`t."solvedAt"`, from, to);
  const responded = between(Prisma.sql`t."firstRespondedAt"`, from, to);
  const [r] = await prisma.$queryRaw<KpiRow[]>(Prisma.sql`
    SELECT
      count(*) FILTER (WHERE ${created}) AS created,
      count(*) FILTER (WHERE ${solved}) AS solved,
      count(*) FILTER (WHERE ${solved} AND t."reopenCount" > 0) AS reopened,
      count(*) FILTER (WHERE t."status" IN (${ACTIVE})) AS open_now,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY t."firstResponseBusinessMinutes") FILTER (WHERE ${responded}) AS frt_p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY t."firstResponseBusinessMinutes") FILTER (WHERE ${responded}) AS frt_p90,
      count(t."firstResponseBusinessMinutes") FILTER (WHERE ${responded}) AS frt_n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY t."resolutionBusinessMinutes") FILTER (WHERE ${solved}) AS res_p50,
      percentile_cont(0.9) WITHIN GROUP (ORDER BY t."resolutionBusinessMinutes") FILTER (WHERE ${solved}) AS res_p90,
      count(t."resolutionBusinessMinutes") FILTER (WHERE ${solved}) AS res_n,
      count(*) FILTER (WHERE ${created} AND t."firstResponseDueAt" IS NOT NULL AND t."firstRespondedAt" IS NOT NULL AND t."firstRespondedAt" <= t."firstResponseDueAt") AS fr_met,
      count(*) FILTER (WHERE ${created} AND t."firstResponseDueAt" IS NOT NULL
                         AND ((t."firstRespondedAt" IS NOT NULL AND t."firstRespondedAt" > t."firstResponseDueAt")
                           OR (t."firstRespondedAt" IS NULL AND t."firstResponseDueAt" < ${now}::timestamp))) AS fr_breached,
      count(*) FILTER (WHERE ${solved} AND t."resolutionDueAt" IS NOT NULL AND t."solvedAt" <= t."resolutionDueAt") AS res_met,
      count(*) FILTER (WHERE ${solved} AND t."resolutionDueAt" IS NOT NULL AND t."solvedAt" > t."resolutionDueAt") AS res_breached
    FROM "Ticket" t
    WHERE ${ticketBase(f)}
      AND (${created} OR ${solved} OR ${responded} OR t."status" IN (${ACTIVE}))`);
  const row = r!;
  const frMet = num(row.fr_met);
  const frBreached = num(row.fr_breached);
  const resMet = num(row.res_met);
  const resBreached = num(row.res_breached);
  return {
    created: num(row.created),
    solved: num(row.solved),
    openNow: num(row.open_now),
    reopened: num(row.reopened),
    reopenRate: share(num(row.reopened), num(row.solved)),
    firstResponse: { median: minutes(row.frt_p50), p90: minutes(row.frt_p90), count: num(row.frt_n) },
    resolution: { median: minutes(row.res_p50), p90: minutes(row.res_p90), count: num(row.res_n) },
    sla: {
      firstResponse: { met: frMet, breached: frBreached, rate: share(frMet, frMet + frBreached) },
      resolution: { met: resMet, breached: resBreached, rate: share(resMet, resMet + resBreached) },
    },
  };
}

type CsatRow = { sent: bigint; sent_answered: bigint; responded: bigint; satisfied: bigint; neutral: bigint; unsatisfied: bigint };

async function csatKpis(f: Filters, from: Date, to: Date) {
  const sent = between(Prisma.sql`s."sentAt"`, from, to);
  const responded = between(Prisma.sql`s."respondedAt"`, from, to);
  const [r] = await prisma.$queryRaw<CsatRow[]>(Prisma.sql`
    SELECT count(*) FILTER (WHERE ${sent}) AS sent,
           count(*) FILTER (WHERE ${sent} AND s."rating" IS NOT NULL) AS sent_answered,
           count(*) FILTER (WHERE ${responded}) AS responded,
           count(*) FILTER (WHERE ${responded} AND s."rating" = 'SATISFIED') AS satisfied,
           count(*) FILTER (WHERE ${responded} AND s."rating" = 'NEUTRAL') AS neutral,
           count(*) FILTER (WHERE ${responded} AND s."rating" = 'UNSATISFIED') AS unsatisfied
      FROM "SatisfactionSurvey" s JOIN "Ticket" t ON t."id" = s."ticketId"
     WHERE ${ticketBase(f)} AND (${sent} OR ${responded})`);
  const row = r!;
  const responses = num(row.responded);
  return {
    sent: num(row.sent),
    responded: responses,
    satisfied: num(row.satisfied),
    neutral: num(row.neutral),
    unsatisfied: num(row.unsatisfied),
    /** Anteil „Zufrieden“ an allen Bewertungen im Zeitraum (CSAT). */
    satisfiedShare: share(num(row.satisfied), responses),
    /** Rücklauf: beantwortete unter den im Zeitraum gesendeten Umfragen. */
    responseRate: share(num(row.sent_answered), num(row.sent)),
  };
}

// ───────────────────────────── Verläufe und Verteilungen ─────────────────────────────

async function series(f: Filters, p: ResolvedPeriod) {
  const buckets = bucketRanges(p);
  const rows = await prisma.$queryRaw<{ i: bigint; created: bigint; solved: bigint; backlog: bigint }[]>(Prisma.sql`
    WITH b AS (
      SELECT x.i, (x.s::timestamptz AT TIME ZONE 'UTC') AS s, (x.e::timestamptz AT TIME ZONE 'UTC') AS e
        FROM unnest(${buckets.map((b) => b.start.toISOString())}::text[], ${buckets.map((b) => b.end.toISOString())}::text[]) WITH ORDINALITY AS x(s, e, i)
    )
    SELECT b.i,
           count(t."id") FILTER (WHERE t."createdAt" >= b.s AND t."createdAt" < b.e) AS created,
           count(t."id") FILTER (WHERE t."solvedAt" >= b.s AND t."solvedAt" < b.e) AS solved,
           count(t."id") FILTER (WHERE t."createdAt" < b.e AND (t."solvedAt" IS NULL OR t."solvedAt" >= b.e)) AS backlog
      FROM b
      LEFT JOIN "Ticket" t ON ${ticketBase(f)} AND t."createdAt" < b.e AND (t."solvedAt" IS NULL OR t."solvedAt" >= b.s)
     GROUP BY b.i ORDER BY b.i`);
  const byIndex = new Map(rows.map((r) => [Number(r.i), r]));
  return buckets.map((b, index) => {
    const r = byIndex.get(index + 1);
    return { key: b.key, label: b.label, start: b.start, end: b.end, created: num(r?.created), solved: num(r?.solved), backlog: num(r?.backlog) };
  });
}

/** Eingang nach Wochentag (1 = Montag) und Stunde in Berliner Zeit: 7 × 24 Zähler. */
async function heatmap(f: Filters, p: ResolvedPeriod) {
  const rows = await prisma.$queryRaw<{ dow: number; hour: number; n: bigint }[]>(Prisma.sql`
    SELECT extract(isodow FROM (t."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin')::int AS dow,
           extract(hour FROM (t."createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Berlin')::int AS hour,
           count(*) AS n
      FROM "Ticket" t
     WHERE ${ticketBase(f)} AND ${between(Prisma.sql`t."createdAt"`, p.from, p.to)}
     GROUP BY 1, 2`);
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const r of rows) grid[r.dow - 1]![r.hour] = num(r.n);
  return grid;
}

type GroupRow = { id: string | null; name: string | null; color?: string | null; created: bigint; solved: bigint; res_p50: number | null; frt_p50: number | null };

async function grouped(f: Filters, p: ResolvedPeriod, by: "category" | "channel" | "assignee") {
  const created = between(Prisma.sql`t."createdAt"`, p.from, p.to);
  const solved = between(Prisma.sql`t."solvedAt"`, p.from, p.to);
  const responded = between(Prisma.sql`t."firstRespondedAt"`, p.from, p.to);
  const select =
    by === "category"
      ? Prisma.sql`t."categoryId" AS id, c."name" AS name, c."color" AS color`
      : by === "channel"
        ? Prisma.sql`t."channel"::text AS id, NULL::text AS name`
        : Prisma.sql`t."assigneeId" AS id, u."name" AS name`;
  const join = by === "category" ? Prisma.sql`LEFT JOIN "Category" c ON c."id" = t."categoryId"` : by === "assignee" ? Prisma.sql`LEFT JOIN "User" u ON u."id" = t."assigneeId"` : Prisma.empty;
  const groupBy = by === "category" ? Prisma.sql`1, 2, 3` : Prisma.sql`1, 2`;
  return prisma.$queryRaw<GroupRow[]>(Prisma.sql`
    SELECT ${select},
           count(*) FILTER (WHERE ${created}) AS created,
           count(*) FILTER (WHERE ${solved}) AS solved,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY t."resolutionBusinessMinutes") FILTER (WHERE ${solved}) AS res_p50,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY t."firstResponseBusinessMinutes") FILTER (WHERE ${responded}) AS frt_p50
      FROM "Ticket" t ${join}
     WHERE ${ticketBase(f)} AND (${created} OR ${solved} OR ${responded})
     GROUP BY ${groupBy}
     ORDER BY count(*) FILTER (WHERE ${created}) DESC, 2`);
}

type EffortRow = { org: string; st: string; duration: bigint | null; billable: bigint | null; nonbillable: bigint | null; entries: bigint };

async function effort(f: Filters, p: ResolvedPeriod) {
  return prisma.$queryRaw<EffortRow[]>(Prisma.sql`
    SELECT te."organizationId" AS org, te."serviceTypeId" AS st,
           sum(te."durationMinutes") AS duration,
           sum(te."billableMinutes") FILTER (WHERE te."billable") AS billable,
           sum(te."durationMinutes") FILTER (WHERE NOT te."billable") AS nonbillable,
           count(*) AS entries
      FROM "TimeEntry" te JOIN "Ticket" t ON t."id" = te."ticketId"
     WHERE ${entryBase(f, p)}
     GROUP BY 1, 2`);
}

async function effortByUser(f: Filters, p: ResolvedPeriod) {
  return prisma.$queryRaw<{ user: string; duration: bigint | null; billable: bigint | null }[]>(Prisma.sql`
    SELECT te."userId" AS "user", sum(te."durationMinutes") AS duration, sum(te."billableMinutes") FILTER (WHERE te."billable") AS billable
      FROM "TimeEntry" te JOIN "Ticket" t ON t."id" = te."ticketId"
     WHERE ${entryBase(f, p)}
     GROUP BY 1`);
}

async function customers(f: Filters, p: ResolvedPeriod) {
  const created = between(Prisma.sql`t."createdAt"`, p.from, p.to);
  const solved = between(Prisma.sql`t."solvedAt"`, p.from, p.to);
  return prisma.$queryRaw<{ id: string; created: bigint; solved: bigint; open_now: bigint }[]>(Prisma.sql`
    SELECT t."organizationId" AS id,
           count(*) FILTER (WHERE ${created}) AS created,
           count(*) FILTER (WHERE ${solved}) AS solved,
           count(*) FILTER (WHERE t."status" IN (${ACTIVE})) AS open_now
      FROM "Ticket" t
     WHERE ${ticketBase(f)} AND (${created} OR ${solved} OR t."status" IN (${ACTIVE}))
     GROUP BY 1`);
}

async function csatByAssignee(f: Filters, p: ResolvedPeriod) {
  return prisma.$queryRaw<{ id: string | null; responded: bigint; satisfied: bigint }[]>(Prisma.sql`
    SELECT t."assigneeId" AS id, count(*) AS responded, count(*) FILTER (WHERE s."rating" = 'SATISFIED') AS satisfied
      FROM "SatisfactionSurvey" s JOIN "Ticket" t ON t."id" = s."ticketId"
     WHERE ${ticketBase(f)} AND ${between(Prisma.sql`s."respondedAt"`, p.from, p.to)}
     GROUP BY 1`);
}

async function latestSurveys(f: Filters, p: ResolvedPeriod) {
  return prisma.$queryRaw<
    { number: number; subject: string; organizationId: string; organization: string; contact: string; rating: "SATISFIED" | "NEUTRAL" | "UNSATISFIED"; feedback: string | null; respondedAt: Date; assignee: string | null; channel: "EMAIL" | "PORTAL" }[]
  >(Prisma.sql`
    SELECT t."number", t."subject", t."organizationId", o."name" AS organization,
           concat_ws(' ', ct."firstName", ct."lastName") AS contact,
           s."rating"::text AS rating, s."feedback", s."respondedAt", u."name" AS assignee, s."channel"::text AS channel
      FROM "SatisfactionSurvey" s
      JOIN "Ticket" t ON t."id" = s."ticketId"
      JOIN "Organization" o ON o."id" = t."organizationId"
      JOIN "Contact" ct ON ct."id" = s."contactId"
      LEFT JOIN "User" u ON u."id" = t."assigneeId"
     WHERE ${ticketBase(f)} AND ${between(Prisma.sql`s."respondedAt"`, p.from, p.to)}
     ORDER BY s."respondedAt" DESC
     LIMIT 200`);
}

/** KI-Nutzen: Analysen, Übernahmen, Rückmeldungen – und Tickets mit/ohne übernommene Analyse im Vergleich. */
async function aiBenefit(f: Filters, p: ResolvedPeriod) {
  const inRange = between(Prisma.sql`a."createdAt"`, p.from, p.to);
  const [[usage], [feedback], compare] = await Promise.all([
    prisma.$queryRaw<{ analyzed: bigint; applied: bigint }[]>(Prisma.sql`
      SELECT count(DISTINCT a."ticketId") AS analyzed,
             count(DISTINCT a."ticketId") FILTER (WHERE cardinality(a."appliedFields") > 0) AS applied
        FROM "TicketAnalysis" a JOIN "Ticket" t ON t."id" = a."ticketId"
       WHERE ${ticketBase(f)} AND a."status" = 'SUCCEEDED' AND ${inRange}`),
    prisma.$queryRaw<{ up: bigint; down: bigint }[]>(Prisma.sql`
      SELECT count(*) FILTER (WHERE fb."rating" = 'UP') AS up, count(*) FILTER (WHERE fb."rating" = 'DOWN') AS down
        FROM "AiFeedback" fb JOIN "TicketAnalysis" a ON a."id" = fb."analysisId" JOIN "Ticket" t ON t."id" = a."ticketId"
       WHERE ${ticketBase(f)} AND ${inRange}`),
    prisma.$queryRaw<{ ai: boolean; tickets: bigint; frt_p50: number | null; res_p50: number | null }[]>(Prisma.sql`
      SELECT EXISTS (SELECT 1 FROM "TicketAnalysis" a WHERE a."ticketId" = t."id" AND cardinality(a."appliedFields") > 0) AS ai,
             count(*) AS tickets,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY t."firstResponseBusinessMinutes") AS frt_p50,
             percentile_cont(0.5) WITHIN GROUP (ORDER BY t."resolutionBusinessMinutes") AS res_p50
        FROM "Ticket" t
       WHERE ${ticketBase(f)} AND ${between(Prisma.sql`t."createdAt"`, p.from, p.to)}
       GROUP BY 1`),
  ]);
  const analyzed = num(usage?.analyzed);
  if (analyzed === 0) return null;
  const side = (ai: boolean) => {
    const r = compare.find((c) => c.ai === ai);
    return { tickets: num(r?.tickets), firstResponseMedian: minutes(r?.frt_p50), resolutionMedian: minutes(r?.res_p50) };
  };
  return {
    analyzed,
    applied: num(usage?.applied),
    appliedShare: share(num(usage?.applied), analyzed),
    feedbackUp: num(feedback?.up),
    feedbackDown: num(feedback?.down),
    withAi: side(true),
    withoutAi: side(false),
  };
}

// ───────────────────────────── Gesamtbericht ─────────────────────────────

export async function getReport(ctx: Ctx, query: ReportQuery, now: Date = new Date()) {
  assertCan(ctx, "report.read");
  const p = resolvePeriod(query, now);
  const f: Filters = { orgIds: effectiveOrganizationIds(ctx, query.organizationId), assignee: query.assignee, categoryId: query.categoryId, channel: query.channel };
  const prev = previousPeriod(p);

  const [kpis, prevKpis, csat, prevCsat, history, heat, categories, channels, assignees, effortRows, effortUsers, customerRows, csatAssignees, surveys, ai, quotas] = await Promise.all([
    ticketKpis(f, p.from, p.to, now),
    ticketKpis(f, prev.from, prev.to, now),
    csatKpis(f, p.from, p.to),
    csatKpis(f, prev.from, prev.to),
    series(f, p),
    heatmap(f, p),
    grouped(f, p, "category"),
    grouped(f, p, "channel"),
    grouped(f, p, "assignee"),
    effort(f, p),
    effortByUser(f, p),
    customers(f, p),
    csatByAssignee(f, p),
    latestSurveys(f, p),
    aiBenefit(f, p),
    quotaOverview(f.orgIds, now),
  ]);

  // Namen für Kunden und Leistungsarten (nur die vorkommenden; Kunden ohnehin nur im Kundenumfang).
  const orgIds = [...new Set([...effortRows.map((r) => r.org), ...customerRows.map((r) => r.id)])];
  const [orgs, serviceTypes] = await Promise.all([
    prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true, logoStorageKey: true, logoSha256: true } }),
    prisma.serviceType.findMany({ select: { id: true, name: true, sortOrder: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
  ]);
  const orgName = new Map(orgs.map((o) => [o.id, o]));
  const stName = new Map(serviceTypes.map((s) => [s.id, s.name]));

  const effortByOrg = new Map<string, { duration: number; billable: number; nonBillable: number; byServiceType: Map<string, { duration: number; billable: number; nonBillable: number }> }>();
  for (const r of effortRows) {
    const entry = effortByOrg.get(r.org) ?? { duration: 0, billable: 0, nonBillable: 0, byServiceType: new Map() };
    const st = entry.byServiceType.get(r.st) ?? { duration: 0, billable: 0, nonBillable: 0 };
    st.duration += num(r.duration);
    st.billable += num(r.billable);
    st.nonBillable += num(r.nonbillable);
    entry.byServiceType.set(r.st, st);
    entry.duration += num(r.duration);
    entry.billable += num(r.billable);
    entry.nonBillable += num(r.nonbillable);
    effortByOrg.set(r.org, entry);
  }
  const effortByServiceType = new Map<string, { duration: number; billable: number; nonBillable: number }>();
  for (const r of effortRows) {
    const st = effortByServiceType.get(r.st) ?? { duration: 0, billable: 0, nonBillable: 0 };
    st.duration += num(r.duration);
    st.billable += num(r.billable);
    st.nonBillable += num(r.nonbillable);
    effortByServiceType.set(r.st, st);
  }
  const effortTotals = [...effortByServiceType.values()].reduce((a, b) => ({ duration: a.duration + b.duration, billable: a.billable + b.billable, nonBillable: a.nonBillable + b.nonBillable }), { duration: 0, billable: 0, nonBillable: 0 });

  const customerTable = orgIds
    .map((id) => {
      const c = customerRows.find((r) => r.id === id);
      const e = effortByOrg.get(id);
      const o = orgName.get(id);
      return {
        organizationId: id,
        name: o?.name ?? "(unbekannt)",
        logoUrl: o ? organizationLogoUrl(o) : null,
        created: num(c?.created),
        solved: num(c?.solved),
        openNow: num(c?.open_now),
        effortMinutes: e?.duration ?? 0,
        billableMinutes: e?.billable ?? 0,
        nonBillableMinutes: e?.nonBillable ?? 0,
      };
    })
    .filter((c) => c.created || c.solved || c.openNow || c.effortMinutes)
    .sort((a, b) => b.created - a.created || b.effortMinutes - a.effortMinutes || a.name.localeCompare(b.name, "de"));

  const userMinutes = new Map(effortUsers.map((u) => [u.user, { duration: num(u.duration), billable: num(u.billable) }]));
  const csatOf = new Map(csatAssignees.map((c) => [c.id ?? "none", c]));
  const userNames = await prisma.user.findMany({ where: { id: { in: [...userMinutes.keys()].filter((id) => !assignees.some((a) => a.id === id)) } }, select: { id: true, name: true } });
  const assigneeTable = [
    ...assignees.map((a) => ({ id: a.id, name: a.name })),
    ...userNames.map((u) => ({ id: u.id as string | null, name: u.name as string | null })),
  ].map((a) => {
    const row = assignees.find((x) => x.id === a.id);
    const c = csatOf.get(a.id ?? "none");
    return {
      userId: a.id,
      name: a.id ? (a.name ?? "(unbekannt)") : "Ohne Bearbeiter",
      created: num(row?.created),
      solved: num(row?.solved),
      firstResponseMedian: minutes(row?.frt_p50),
      resolutionMedian: minutes(row?.res_p50),
      csatResponses: num(c?.responded),
      satisfiedShare: share(num(c?.satisfied), num(c?.responded)),
      effortMinutes: a.id ? (userMinutes.get(a.id)?.duration ?? 0) : 0,
    };
  });

  return {
    generatedAt: now,
    period: { ...p, previousFrom: prev.from, previousTo: prev.to },
    filters: { organizationId: query.organizationId ?? null, assignee: query.assignee ?? null, categoryId: query.categoryId ?? null, channel: query.channel ?? null },
    kpis: { ...kpis, csat, effort: { totalMinutes: effortTotals.duration, billableMinutes: effortTotals.billable, nonBillableMinutes: effortTotals.nonBillable } },
    previous: {
      created: prevKpis.created,
      solved: prevKpis.solved,
      reopenRate: prevKpis.reopenRate,
      firstResponseMedian: prevKpis.firstResponse.median,
      resolutionMedian: prevKpis.resolution.median,
      slaFirstResponseRate: prevKpis.sla.firstResponse.rate,
      slaResolutionRate: prevKpis.sla.resolution.rate,
      satisfiedShare: prevCsat.satisfiedShare,
    },
    series: history,
    heatmap: heat,
    categories: categories.map((c) => ({ categoryId: c.id, name: c.id ? (c.name ?? "(gelöscht)") : "Ohne Kategorie", color: c.color ?? null, created: num(c.created), solved: num(c.solved), resolutionMedian: minutes(c.res_p50) })),
    channels: channels.map((c) => ({ channel: c.id!, created: num(c.created), solved: num(c.solved), firstResponseMedian: minutes(c.frt_p50), resolutionMedian: minutes(c.res_p50) })),
    assignees: assigneeTable.sort((a, b) => b.solved - a.solved || b.created - a.created || a.name.localeCompare(b.name, "de")),
    customers: customerTable,
    effortByCustomer: [...effortByOrg.entries()]
      .map(([id, e]) => ({
        organizationId: id,
        name: orgName.get(id)?.name ?? "(unbekannt)",
        totalMinutes: e.duration,
        billableMinutes: e.billable,
        nonBillableMinutes: e.nonBillable,
        serviceTypes: [...e.byServiceType.entries()].map(([st, v]) => ({ serviceTypeId: st, name: stName.get(st) ?? "(unbekannt)", totalMinutes: v.duration, billableMinutes: v.billable, nonBillableMinutes: v.nonBillable })),
      }))
      .sort((a, b) => b.totalMinutes - a.totalMinutes),
    effortByServiceType: [...effortByServiceType.entries()]
      .map(([id, v]) => ({ serviceTypeId: id, name: stName.get(id) ?? "(unbekannt)", totalMinutes: v.duration, billableMinutes: v.billable, nonBillableMinutes: v.nonBillable }))
      .sort((a, b) => b.totalMinutes - a.totalMinutes),
    surveys: surveys.map((s) => ({ ...s, ticketNumber: s.number })),
    ai,
    quotas,
  };
}
export type Report = Awaited<ReturnType<typeof getReport>>;

/** Widget „Kontingente“: laufende Verträge mit Kontingent im Kundenumfang, am stärksten verbrauchte zuerst. */
export async function quotaOverview(orgIds: string[] | null, now: Date = new Date()) {
  const contracts = await contractsWithQuota(prisma, orgIds, now);
  const usages = await quotaUsages(prisma, contracts, now);
  const orgOf = new Map(contracts.map((c) => [c.id, c.organization.name]));
  return usages
    .map((u) => ({
      ...u,
      organizationName: orgOf.get(u.contractId) ?? "",
      ratio: u.includedMinutes > 0 ? Math.round((u.usedMinutes / u.includedMinutes) * 1000) / 1000 : null,
      remainingMinutes: u.includedMinutes - u.usedMinutes,
      thresholds: reachedThresholds(u.usedMinutes, u.includedMinutes),
    }))
    .sort((a, b) => (b.ratio ?? 0) - (a.ratio ?? 0) || a.organizationName.localeCompare(b.organizationName, "de"));
}
