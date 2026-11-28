import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Aethryn – Multi-provider AI Router", template: "%s · Aethryn" },
  description: "Aethryn is a premium multi-provider AI router and gateway with an agentic Playground, Media Studio, combo models and a Claude-Code-compatible API. Crafted by Samir Uddin Ahmed.",
  applicationName: "Aethryn",
  authors: [{ name: "Samir Uddin Ahmed" }],
  creator: "Samir Uddin Ahmed",
  manifest: "/manifest.webmanifest",
  icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml" }, { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Aethryn", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#080b10",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
