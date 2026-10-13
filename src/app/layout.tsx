import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "@fontsource-variable/roboto";
import "@fontsource-variable/roboto-mono";
import "./globals.css";
import { Providers } from "./providers";

export const metadata: Metadata = {
  title: { default: "xperteer ServiceDesk", template: "%s – xperteer ServiceDesk" },
  description: "Service-Management für xperteer",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Nonce der Content-Security-Policy (siehe src/proxy.ts) für eingebettete Skripte.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="de" suppressHydrationWarning>
      <body>
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}
