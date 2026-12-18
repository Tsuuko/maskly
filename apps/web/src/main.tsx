import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./app.js";
import "./styles.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  },
});

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing.");

async function enableApiMocking() {
  if (import.meta.env.VITE_API_MOCKING !== "true") return;
  const { worker } = await import("./mocks/browser.js");
  await worker.start({
    onUnhandledFrame({ frame, defaults }) {
      const { data } = frame;
      if (frame.protocol !== "http" || !data || typeof data !== "object" || !("request" in data))
        return;
      const { request } = data;
      if (request instanceof Request && new URL(request.url).pathname.startsWith("/api/"))
        defaults.warn();
    },
  });
}

try {
  await enableApiMocking();
} catch (error) {
  console.error("API mocking could not be started. Continuing without mocks.", error);
}
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
