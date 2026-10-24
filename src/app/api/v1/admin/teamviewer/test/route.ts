import { api } from "@/lib/api";
import { testTeamViewerConnection } from "@/modules/teamviewer/service";

/** Verbindungstest gegen TeamViewer mit dem gespeicherten Token (nur lesende Aufrufe, kein Servicefall). */
export const POST = api({ permission: "teamviewer.manage" }, ({ ctx }) => testTeamViewerConnection(ctx));
