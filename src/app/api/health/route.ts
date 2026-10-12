import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Liveness-/Readiness-Probe für Docker und Monitoring. */
export async function GET(): Promise<Response> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return Response.json({ status: "ok" });
  } catch {
    return Response.json({ status: "error", detail: "Datenbank nicht erreichbar" }, { status: 503 });
  }
}
