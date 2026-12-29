"use client";

import { ThemeProvider } from "next-themes";
import { Toaster } from "sonner";

function Toasts() {
  return <Toaster theme="dark" position="top-center" richColors closeButton />;
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" forcedTheme="dark" disableTransitionOnChange>
      {children}
      <Toasts />
    </ThemeProvider>
  );
}
