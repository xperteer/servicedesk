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

/**
 * Mobil: `viewport-fit=cover` nutzt die ganze Fläche bis in die Gerätekanten (Abstände über env(safe-area-inset-*)),
 * `interactive-widget=resizes-content` verkleinert unter Android das Layout, wenn die Bildschirmtastatur erscheint –
 * so bleibt der Editor über der Tastatur. Die Farbe der Browserleiste folgt der Fläche der Kopfzeile.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#181d25" },
  ],
};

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
