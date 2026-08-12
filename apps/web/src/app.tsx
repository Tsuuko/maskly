import type { Settings } from "@maskly/shared";
import {
  Activity,
  AtSign,
  ExternalLink,
  Inbox,
  ListChecks,
  Settings as SettingsIcon,
  Shield,
} from "lucide-react";
import { useEffect, useState } from "react";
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
  const [metricsUrl, setMetricsUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void api<Settings>("/settings")
      .then((settings) => {
        if (!cancelled) setMetricsUrl(settings.emailWorkerMetricsUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="app-shell">
      <aside>
        <div className="brand">
          <span>m</span>
          <strong>maskly</strong>
        </div>
        <nav>
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to}>
              <Icon size={18} />
              <span>{label}</span>
            </NavLink>
          ))}
          {metricsUrl ? (
            <a href={metricsUrl} target="_blank" rel="noreferrer">
              <Activity size={18} />
              <span>Email Metrics</span>
              <ExternalLink className="nav-external-icon" size={13} />
            </a>
          ) : null}
        </nav>
        <div className="sidebar-foot">Private email routing</div>
      </aside>
      <main>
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
