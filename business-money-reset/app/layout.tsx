import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "The 7-Day Business Money Reset | Why Am I Busy But Broke?",
  description: "A practical 7-day business money audit for Nigerian small business owners. Find cash leaks, understand real profit and leave with a 30-day action plan.",
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://reset.unbarmore.com"),
  openGraph: { title: "Why Am I Busy But Broke?", description: "Find where your business money is going in 7 practical days.", type: "website" }
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}