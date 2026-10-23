import type { Metadata } from "next";
import { Suspense } from "react";
import { ReportScreen } from "@/components/reports/report-screen";

export const metadata: Metadata = { title: "Auswertung" };

export default function ReportsPage() {
  return (
    <Suspense>
      <ReportScreen />
    </Suspense>
  );
}
