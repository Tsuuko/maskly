import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./app.js";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing.");

async function enableApiMocking() {
  if (import.meta.env.VITE_API_MOCKING !== "true") return;
  const { worker } = await import("./mocks/browser.js");
  await worker.start({
    onUnhandledRequest(request, print) {
      if (new URL(request.url).pathname.startsWith("/api/")) print.warning();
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
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
