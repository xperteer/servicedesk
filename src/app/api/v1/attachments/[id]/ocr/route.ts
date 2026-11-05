import { api } from "@/lib/api";
import { recognizeAttachmentText } from "@/modules/attachments/ocr";

/** „Text erkennen“ an einem Bildanhang (KI, nur mit erlaubter KI-Verarbeitung des Kunden). */
export const POST = api<{ id: string }>({ permission: "ticket.read" }, async ({ ctx, params }) => recognizeAttachmentText(ctx, params.id));
