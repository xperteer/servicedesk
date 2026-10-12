import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 text-center">
      <p className="text-[15px] font-semibold">Diese Seite gibt es nicht</p>
      <p className="mt-1 text-ink-2">Die Adresse ist falsch oder der Inhalt wurde verschoben.</p>
      <Link href="/tickets" className="mt-4 inline-flex h-8 items-center rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover">
        Zu den Tickets
      </Link>
    </main>
  );
}
