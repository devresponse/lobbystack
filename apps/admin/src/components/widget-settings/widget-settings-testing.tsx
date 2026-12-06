// A fake widget API and the page around it, for the widget settings tests:
// the list answers what the last POST and PATCH left, as the server would.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createInstance, type i18n as I18nextInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { vi } from "vitest";

import receptionistsEn from "../../../public/locales/en/receptionists.json";
import settingsEn from "../../../public/locales/en/settings.json";
import receptionistsFr from "../../../public/locales/fr/receptionists.json";
import settingsFr from "../../../public/locales/fr/settings.json";
import { LiveWidgetSettingsSurface } from "../live-widget-settings-surface";
import { receptionistChoicesQueryKey, type ReceptionistOption } from "../receptionists/receptionist-choices";
import type { WidgetRecord } from "./widget-draft";

export const copy = settingsEn.widget;

export const i18n: I18nextInstance = createInstance();
export async function initI18n(lng = "en") {
  await i18n.init({ lng, fallbackLng: "en", defaultNS: "settings", interpolation: { escapeValue: false }, resources: { en: { settings: settingsEn, receptionists: receptionistsEn }, fr: { settings: settingsFr, receptionists: receptionistsFr } } });
}

export function receptionist(id: string, name: string, values: Partial<ReceptionistOption> = {}): ReceptionistOption {
  return { id, name, description: "", handle: null, isDefault: false, status: "active", listed: true, sortOrder: 0, locale: null, knowledgeScope: "audience", ...values };
}

export function widget(id: string, label: string | null, values: Partial<WidgetRecord> = {}): WidgetRecord {
  return { id, key: `wk_live_${id}`, label, status: "active", allowedOrigins: ["https://clinic.example"], config: { position: "bottom-right", title: "", leadForm: { enabled: false, requirePhone: false, requireEmail: false, showBeforeChat: false }, liveChat: { enabled: false } }, lastUsedAt: null, createdAt: "2026-10-01T00:00:00.000Z", receptionistId: null, ...values };
}

type Refusal = { status: number; body: Record<string, unknown> };
export type SetupOptions = {
  keys?: WidgetRecord[];
  receptionists?: ReceptionistOption[];
  role?: string;
  issuanceEnabled?: boolean;
  defaultOrigin?: string;
  refuseCreate?: Refusal;
  refusePatch?: Refusal;
};

const clients: QueryClient[] = [];

export function setup({ keys = [], receptionists = [], role = "business_owner", issuanceEnabled = true, defaultOrigin = "", refuseCreate, refusePatch }: SetupOptions = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  let rows = keys.map((row) => ({ ...row }));
  client.setQueryData(["businesses"], { businesses: [{ businessId: "business", name: "Kitsilano Physio", active: true, role }] });
  client.setQueryData(["billing", "business"], { account: { plan: "pro" }, widgetIssuanceEnabled: issuanceEnabled });
  client.setQueryData(["widget-keys", "business"], { keys: rows });
  client.setQueryData(receptionistChoicesQueryKey("business"), { receptionists });
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    if (url.includes("/api/widget-keys") && init?.method === "POST") {
      if (refuseCreate) return Response.json(refuseCreate.body, { status: refuseCreate.status });
      const id = `created${rows.length + 1}`;
      const created = widget(id, (body.label as string | undefined) ?? null, { allowedOrigins: body.allowedOrigins as string[], config: body.config as WidgetRecord["config"], createdAt: "2026-12-06T00:00:00.000Z", receptionistId: (body.receptionistId as string | undefined) ?? null });
      rows = [created, ...rows];
      const { key, ...record } = created;
      return Response.json({ ok: true, key: { id, key }, record });
    }
    if (url.includes("/api/widget-keys") && init?.method === "PATCH") {
      if (refusePatch) return Response.json(refusePatch.body, { status: refusePatch.status });
      const id = new URL(url, "http://localhost").searchParams.get("id");
      rows = rows.map((row) => row.id !== id ? row : {
        ...row,
        ...(body.label !== undefined ? { label: body.label as string | null } : {}),
        ...(body.allowedOrigins ? { allowedOrigins: body.allowedOrigins as string[] } : {}),
        ...(body.config ? { config: body.config as WidgetRecord["config"] } : {}),
        ...(body.status ? { status: body.status as WidgetRecord["status"], key: body.status === "revoked" ? null : row.key } : {}),
        ...(body.receptionistId ? { receptionistId: body.receptionistId as string } : {}),
      });
      const { key: _key, ...record } = rows.find((row) => row.id === id)!;
      return Response.json({ ok: true, record });
    }
    if (url.includes("/api/widget-keys")) return Response.json({ keys: rows });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  // jsdom lays nothing out, so it has no scrolling.
  Element.prototype.scrollIntoView ??= () => undefined;
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  render(<I18nextProvider i18n={i18n}><QueryClientProvider client={client}><LiveWidgetSettingsSurface defaultOrigin={defaultOrigin} /></QueryClientProvider></I18nextProvider>);
  const bodies = (method: string) => fetchMock.mock.calls.filter(([, init]) => init?.method === method).map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
  return { client, fetchMock, bodies, writeText };
}

export function clearClients() {
  clients.forEach((client) => client.clear());
  clients.length = 0;
}

/** A widget's line in the list, by the start of its name. */
export function widgetLine(name: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

/** Opens a widget's line and gives its form. */
export async function openWidget(name: string): Promise<HTMLElement> {
  await userEvent.click(widgetLine(name));
  return await screen.findByRole("region", { name: new RegExp(`^${name}`) });
}

/** Opens the New widget dialog. */
export async function openNewWidget(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole("button", { name: copy.list.new }));
  return await screen.findByRole("dialog", { name: copy.create.title });
}

/** Picks a receptionist in the dropdown inside `scope`. */
export async function pickReceptionist(scope: HTMLElement, name: string) {
  await userEvent.click(within(scope).getByRole("combobox", { name: /^Receptionist/ }));
  // The open list is drawn over the page, outside the form.
  await userEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: new RegExp(`^${name}`) }));
}

/** The first of the two Save buttons, at the top of a widget's form. */
export function saveButton(form: HTMLElement): HTMLElement {
  return within(form).getAllByRole("button", { name: copy.actions.save })[0]!;
}
