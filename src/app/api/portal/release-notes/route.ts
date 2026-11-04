import { portalApi } from "@/modules/portal/api";
import { listPortalReleaseNotes } from "@/modules/releasenotes/service";

/** Versionshinweise für den eigenen Kunden (veröffentlichte, für „alle“ oder ausdrücklich freigegeben). */
export const GET = portalApi(({ ctx }) => listPortalReleaseNotes(ctx));
