import type { Settings } from "@maskly/shared";
import {
  Activity,
  AtSign,
  ExternalLink,
  Inbox,
  ListChecks,
  Menu,
  Settings as SettingsIcon,
  Shield,
  X,
} from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate, NavLink, Outlet, Route, Routes } from "react-router-dom";
import { api } from "./api.js";
import { AliasesPage } from "./pages/aliases.js";
import { BlockingPage } from "./pages/blocking.js";
import { FailedInboxPage } from "./pages/failed-inbox.js";
import { LogsPage } from "./pages/logs.js";
import { NumberingPage } from "./pages/numbering.js";
import { SettingsPage } from "./pages/settings.js";

const nav = [
  { to: "/aliases", label: "Aliases", icon: AtSign },
  { to: "/failed-inbox", label: "Failed Inbox", icon: Inbox },
  { to: "/logs", label: "Receive Logs", icon: ListChecks },
  { to: "/blocking", label: "Blocking", icon: Shield },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

function Layout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => api<Settings>("/settings", { signal }),
  });
  const metricsUrl = settingsQuery.data?.emailWorkerMetricsUrl ?? null;

  return (
    <div className="app-shell">
      {sidebarOpen ? (
        <button
          type="button"
          className="sidebar-scrim"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
        />
      ) : null}
      <aside className={sidebarOpen ? "open" : ""}>
        <div className="brand">
          <span>m</span>
          <strong>maskly</strong>
          <button
            type="button"
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={() => setSidebarOpen(false)}
          >
            <X size={18} />
          </button>
        </div>
        <nav>
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} onClick={() => setSidebarOpen(false)}>
              <Icon size={18} />
              <span>{label}</span>
            </NavLink>
          ))}
          {metricsUrl ? (
            <a
              href={metricsUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => setSidebarOpen(false)}
            >
              <Activity size={18} />
              <span>Email Metrics</span>
              <ExternalLink className="nav-external-icon" size={13} />
            </a>
          ) : null}
        </nav>
        <div className="sidebar-foot">
          <span>Private email routing</span>
          <span className="sidebar-version">v{__APP_VERSION__}</span>
        </div>
      </aside>
      <main>
        <div className="mobile-topbar">
          <button
            type="button"
            className="mobile-menu-button"
            aria-label="Open navigation"
            onClick={() => setSidebarOpen(true)}
          >
            <Menu size={20} />
          </button>
        </div>
        <Outlet />
      </main>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to="/aliases" replace />} />
        <Route path="/aliases" element={<AliasesPage />} />
        <Route path="/aliases/numbering" element={<NumberingPage />} />
        <Route path="/failed-inbox" element={<FailedInboxPage />} />
        <Route path="/failed-inbox/:id" element={<FailedInboxPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="/blocking" element={<BlockingPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}
