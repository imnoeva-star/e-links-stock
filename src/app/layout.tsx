import type { Metadata, Viewport } from "next";
import Script from "next/script";
import AppInstallPrompt from "@/components/app-install-prompt";
import ServiceWorker from "@/components/service-worker";
import "./globals.css";

export const metadata: Metadata = {
  title: "E-Links Gestion de stock",
  description: "Gestion indépendante des stocks, ventes et alertes E-Links.",
  applicationName: "E-Links Gestion de stock",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: "/icon-192.png",
  },
  appleWebApp: { capable: true, title: "E-Links Stock", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#f6f8fc",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fr">
      <body>
        <Script src="/e-links-intro.js" strategy="beforeInteractive" />
        <ServiceWorker />
        {children}
        <AppInstallPrompt />
      </body>
    </html>
  );
}
