import { AtSign, Inbox, ListChecks, Settings as SettingsIcon } from "lucide-react";
import { Navigate, NavLink, Outlet, Route, Routes } from "react-router-dom";
import { AliasesPage } from "./pages/aliases.js";
import { FailedInboxPage } from "./pages/failed-inbox.js";
import { LogsPage } from "./pages/logs.js";
import { SettingsPage } from "./pages/settings.js";

const nav = [
  { to: "/aliases", label: "Aliases", icon: AtSign },
  { to: "/failed-inbox", label: "Failed Inbox", icon: Inbox },
  { to: "/logs", label: "Receive Logs", icon: ListChecks },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

function Layout() {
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
        <Route path="/failed-inbox" element={<FailedInboxPage />} />
        <Route path="/failed-inbox/:id" element={<FailedInboxPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
    </Routes>
  );
}
