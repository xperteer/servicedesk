import { api } from "@/lib/api";
import { listActiveForwardTargets } from "@/modules/mail/forward-targets";

/** Aktive Weiterleitungsziele für den Weiterleitungs-Editor. */
export const GET = api({ permission: "ticket.read" }, ({ ctx }) => listActiveForwardTargets(ctx));
