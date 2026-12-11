import type { Metadata } from "next";
import { Inclusive_Sans, Onest } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

const display = Inclusive_Sans({ variable: "--font-shunt-display", subsets: ["latin"] });
const body = Onest({ variable: "--font-shunt-body", subsets: ["latin"] });
const sligoil = localFont({
  src: "./fonts/Sligoil-Micro.woff2",
  variable: "--font-shunt-mono",
  weight: "400",
  display: "swap",
  fallback: ["ui-monospace", "monospace"],
  adjustFontFallback: false,
});

export const metadata: Metadata = {
  title: "Shunt",
  description: "Match pad-mount transformers to your electrical specs and find supplier-listed substitutes for your data center.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={[display.variable, body.variable, sligoil.variable].join(" ")}>
      <body>{children}</body>
    </html>
  );
}
