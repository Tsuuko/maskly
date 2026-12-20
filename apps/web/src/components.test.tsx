import type { Settings } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { Dialog, Field } from "./components.js";
import { AliasDialog } from "./pages/aliases.js";
import { NumberingPage } from "./pages/numbering.js";
import { SettingsPage } from "./pages/settings.js";

afterEach(cleanup);

it("associates single controls with unique labels and preserves existing IDs and descriptions", () => {
  render(
    <>
      <Field label="First" hint="First hint">
        <input />
      </Field>
      <Field label="Second" hint="Second hint">
        <input id="existing" aria-describedby="description" />
      </Field>
      <span id="description">Existing description</span>
      <Field label="Choice">
        <select>
          <option>One</option>
        </select>
      </Field>
      <Field label="Notes">
        <textarea />
      </Field>
    </>,
  );
  const first = screen.getByRole("textbox", { name: "First" });
  const second = screen.getByLabelText("Second");
  expect(first.id).not.toBe(second.id);
  expect(second.id).toBe("existing");
  expect(first.getAttribute("aria-describedby")).toBe(screen.getByText("First hint").id);
  expect(second.getAttribute("aria-describedby")).toBe(
    `description ${screen.getByText("Second hint").id}`,
  );
  expect(screen.getByRole("combobox", { name: "Choice" })).toBe(screen.getByLabelText("Choice"));
  expect(screen.getByRole("textbox", { name: "Notes" })).toBe(screen.getByLabelText("Notes"));
});

it("names all page fields without nesting labels or combining controls under a label", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  const settings: Settings = {
    domains: [
      {
        id: "domain",
        domain: "example.test",
        isDefault: true,
        verified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    emailWorkerMetricsUrl: "",
    destinations: [
      { id: "one", email: "one@example.test", status: "verified" },
      { id: "two", email: "two@example.test", status: "verified" },
    ],
    defaultDestinationId: "one",
    catchAllDestinationIds: ["one"],
    defaultGenerationMode: "site_random",
    defaultSiteRandomLength: 6,
    defaultRandomLength: 12,
    defaultIncrementalPrefix: false,
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
    lastDestinationSyncAt: null,
  };
  client.setQueryData(["settings"], settings);
  client.setQueryData(["numbering", ""], {
    pages: [
      {
        items: [{ siteKey: "example.test", aliasCount: 1, nextNumber: 1, updatedAt: null }],
        page: 1,
        totalPages: 1,
      },
    ],
    pageParams: [1],
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(<SettingsPage />, { wrapper });
  await screen.findByRole("combobox", { name: "Default destination" });
  expect(screen.getByRole("combobox", { name: "Generation mode" })).toBeTruthy();
  expect(screen.getByRole("spinbutton", { name: "Site random length" })).toBeTruthy();
  expect(screen.getByRole("spinbutton", { name: "Random length" })).toBeTruthy();
  const catchAll = within(screen.getByRole("group", { name: "Catch-all destinations" }));
  expect(catchAll.getByRole("checkbox", { name: "one@example.test" })).toBeTruthy();
  expect(catchAll.getByLabelText("two@example.test")).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "Number site aliases" })).getByRole("checkbox", {
      name: "Increment the number for each site alias",
    }),
  ).toBeTruthy();

  view.rerender(<AliasDialog alias={null} onClose={vi.fn()} onSaved={vi.fn()} />);
  const mode = within(screen.getByRole("group", { name: "Generation mode" }));
  expect(mode.getByRole("button", { name: "Site + random" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Site name" })).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "Site name" }).closest(".field")?.nextElementSibling,
  ).toBe(screen.getByRole("textbox", { name: "Site URL" }).closest(".field"));
  expect(screen.getByRole("spinbutton", { name: "Random length" })).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "Numbering" })).getByLabelText("Use next number"),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("group", { name: "Destinations" })).getAllByRole("checkbox"),
  ).toHaveLength(2);
  for (const name of ["Label", "Site URL", "Note", "Blocked subjects"]) {
    expect(screen.getByRole("textbox", { name })).toBe(screen.getByLabelText(name));
  }
  fireEvent.click(mode.getByRole("button", { name: "Manual" }));
  expect(screen.getByRole("textbox", { name: "Local part" })).toBeTruthy();
  // Two domains expose the domain selector without fetching another settings snapshot.
  client.setQueryData(["settings"], {
    ...settings,
    domains: [
      ...settings.domains,
      {
        id: "other",
        domain: "other.test",
        isDefault: false,
        verified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
  await screen.findByRole("combobox", { name: "Domain" });
  expect(view.container.querySelector("label label")).toBeNull();
  for (const label of view.container.querySelectorAll("label")) {
    expect(label.querySelectorAll("input, select, textarea, button").length).toBeLessThanOrEqual(1);
  }

  view.rerender(<NumberingPage />);
  expect(screen.getByRole("spinbutton", { name: "Next generated number" })).toBe(
    screen.getByLabelText("Next generated number"),
  );
});

it("focuses dialogs on open and closes them with Escape", () => {
  const onClose = vi.fn();
  render(
    <Dialog title="Example" onClose={onClose}>
      <button type="button">Inner</button>
    </Dialog>,
  );
  const dialog = screen.getByRole("dialog", { name: "Example" });
  expect(document.activeElement).toBe(dialog);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalledOnce();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onClose).toHaveBeenCalledOnce();
});

it("traps Tab focus inside dialogs and restores focus when they close", () => {
  const onClose = vi.fn();
  function Harness({ open }: { open: boolean }) {
    return (
      <>
        <button type="button">Trigger</button>
        {open ? (
          <Dialog title="Example" onClose={onClose}>
            <button type="button">Inner</button>
          </Dialog>
        ) : null}
      </>
    );
  }
  const view = render(<Harness open={false} />);
  const trigger = screen.getByRole("button", { name: "Trigger" });
  trigger.focus();
  view.rerender(<Harness open />);
  expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Example" }));
  const close = screen.getByRole("button", { name: "Close" });
  const inner = screen.getByRole("button", { name: "Inner" });
  close.focus();
  fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(inner);
  fireEvent.keyDown(window, { key: "Tab" });
  expect(document.activeElement).toBe(close);
  view.rerender(<Harness open={false} />);
  expect(document.activeElement).toBe(trigger);
});
