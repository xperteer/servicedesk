import type { Metadata } from "next";
import { Suspense } from "react";
import { MailInboxScreen } from "@/components/mail/mail-inbox-screen";

export const metadata: Metadata = { title: "E-Mail-Eingang" };

export default function MailPage() {
  return (
    <Suspense>
      <MailInboxScreen />
    </Suspense>
  );
}
