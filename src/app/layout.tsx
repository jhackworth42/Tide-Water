import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import "@fontsource-variable/figtree";
import "./globals.css";
import { FreshDeploy } from "@/components/fresh-deploy";
import { Providers } from "@/components/providers";
import { Shell } from "@/components/shell";

export const metadata: Metadata = {
  title: { default: "Tidewater Finance", template: "%s · Tidewater" },
  description: "Your accounts, spending, budgets and investments in one private place.",
  icons: { icon: "/icon.svg", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "Tidewater", statusBarStyle: "black-translucent" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f5f9" },
    { media: "(prefers-color-scheme: dark)", color: "#0a101c" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* The sign-in gate covers every file, so the browser has to send cookies for this one too. */}
        <link rel="manifest" href="/manifest.webmanifest" crossOrigin="use-credentials" />
      </head>
      <body>
        <Providers>
          <FreshDeploy />
          <Shell>
            <Suspense>{children}</Suspense>
          </Shell>
        </Providers>
      </body>
    </html>
  );
}
