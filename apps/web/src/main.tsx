import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { App } from "@/App";
import { core } from "@/data/core";
import { applyPreferences, usePreferences } from "@/stores/preferences";
import "@/index.css";

// Apply the theme before the first paint, then connect to the core.
applyPreferences(usePreferences.getState());
core.connect();

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false } },
});

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster
        position="bottom-right"
        offset={36}
        toastOptions={{
          className:
            "!bg-surface-2 !border-line-2 !text-fg !shadow-float !rounded-[var(--radius-card)] !text-sm",
        }}
      />
    </QueryClientProvider>
  </StrictMode>,
);
