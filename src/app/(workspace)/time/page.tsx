import type { Metadata } from "next";
import { TimeScreen } from "@/components/time/time-screen";

export const metadata: Metadata = { title: "Zeiterfassung" };

export default function TimePage() {
  return <TimeScreen />;
}
