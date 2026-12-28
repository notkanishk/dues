import { SignOutPush } from "./sign-out-push";
import { Martian_Mono, Stack_Sans_Notch, Stack_Sans_Text } from "next/font/google";

// Argon's type, self-hosted: next/font downloads the files at build time and serves them from Dues; nothing is
// fetched from Google at runtime. Stack Sans Notch (--f-n): names and the wordmark; Stack Sans Text (--f-t): sentences and controls.
const notch = Stack_Sans_Notch({ subsets: ["latin"], variable: "--f-n", fallback: ["sans-serif"] });
const text = Stack_Sans_Text({ subsets: ["latin"], variable: "--f-t", fallback: ["system-ui", "sans-serif"] });
// Martian Mono (--f-m): what is copied (Bill numbers, GSTINs, References), narrowed on the wdth axis.
const mono = Martian_Mono({ subsets: ["latin"], variable: "--f-m", axes: ["wdth"], fallback: ["ui-monospace", "monospace"] });

export const metadata = {
  title: "Dues",
  manifest: "/manifest.webmanifest",
  icons: [
    { rel: "icon", url: "/favicon.svg", type: "image/svg+xml", sizes: "32x32" },
    { rel: "icon", url: "/favicon-16.svg", type: "image/svg+xml", sizes: "16x16" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${notch.variable} ${text.variable} ${mono.variable}`}>
      <body>
        {children}
        <SignOutPush />
      </body>
    </html>
  );
}
