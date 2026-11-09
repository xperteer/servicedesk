import { api } from "@/lib/api";
import { getContactGreetingSuggestion } from "@/modules/organizations/greeting-learning";

/** Anrede aus früheren Antworten an diesen Ansprechpartner (Vorschlag für Frau/Herr). */
export const GET = api<{ id: string }>({ permission: "customer.read" }, ({ ctx, params }) => getContactGreetingSuggestion(ctx, params.id));
