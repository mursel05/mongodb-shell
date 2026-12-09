import type { Metadata, Viewport } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "./globals.css";

export const metadata: Metadata = {
  title: "MongoDB Shell — mongodb.mursal.dev",
  description: "A mongosh-style MongoDB shell in your browser. Paste a connection string and run queries.",
};

export const viewport: Viewport = {
  themeColor: "#0a1120",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-dvh font-sans antialiased">{children}</body>
    </html>
  );
}
