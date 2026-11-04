import type { Metadata } from "next";
import { InstalledBaseScreen } from "@/components/reports/installed-base";

export const metadata: Metadata = { title: "Installed Base" };

export default function InstalledBasePage() {
  return <InstalledBaseScreen />;
}
