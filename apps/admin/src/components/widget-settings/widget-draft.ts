// What the widget settings page edits, and the rules it follows, kept apart
// from the components so they can be tested on their own: how a typed website
// becomes the address the widget allows, what a widget is named when its name
// is left empty, and when a change is really a change.

import { isInterfaceLocale, normalizeWidgetOrigin, type InterfaceLocale } from "@lobbystack/shared";

export type WidgetPosition = "bottom-right" | "bottom-left" | "bottom-center";
export type WidgetLeadForm = { enabled: boolean; requirePhone?: boolean; requireEmail?: boolean; showBeforeChat?: boolean };
export type WidgetConfig = { color?: string; position?: WidgetPosition; title?: string; subtitle?: string; greeting?: string; localeOverride?: InterfaceLocale; leadForm?: WidgetLeadForm; liveChat?: { enabled: boolean } };
export type WidgetStatus = "active" | "disabled" | "revoked";

/**
 * A widget as GET /api/widget-keys gives it. `key` is null for revoked widgets
 * and for widgets created before keys were kept; receptionistId names who
 * answers its chats (null: the default receptionist).
 */
export type WidgetRecord = { id: string; key: string | null; label: string | null; status: WidgetStatus; allowedOrigins: string[]; config: WidgetConfig; lastUsedAt: string | null; createdAt: string; receptionistId?: string | null };

/** What the editor changes. receptionistId is null until the owner picks a receptionist. */
export type WidgetDraft = { name: string; websites: string[]; config: WidgetConfig; receptionistId: string | null };

/** What Save sends: receptionistId only when the owner picked someone other than who answers now. */
export type WidgetSave = { label: string | null; allowedOrigins: string[]; config: WidgetConfig; receptionistId?: string };

export const DEFAULT_COLOR = "#0f766e";
export const DEFAULT_POSITION: WidgetPosition = "bottom-right";
export const PRESET_COLORS = ["#0f766e", "#1d4ed8", "#7c3aed", "#db2777", "#ea580c", "#16a34a", "#18181b"] as const;

/** A whole color the hex box accepts, with or without its #. Three or six digits, as the color picker understands them. */
const HEX_COLOR = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The typed color as #rrggbb or #rgb in lower case, or null while it isn't a whole color. */
export function hexColor(value: string): string | null {
  const trimmed = value.trim();
  if (!HEX_COLOR.test(trimmed)) return null;
  return `#${trimmed.replace(/^#/, "").toLowerCase()}`;
}

/** A color as the browser's color picker needs it: six digits. */
export function sixDigitColor(color: string): string {
  const hex = hexColor(color) ?? DEFAULT_COLOR;
  return hex.length === 4 ? `#${[...hex.slice(1)].map((digit) => digit + digit).join("")}` : hex;
}

/**
 * A typed website as the origin the widget allows: "shop.example/contact"
 * becomes "https://shop.example", as the server writes it. Null when it isn't
 * a website address: no host with a dot (localhost aside), or not http(s).
 */
export function websiteOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(normalizeWidgetOrigin(trimmed));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.hostname !== "localhost" && !/^[^.]+(\.[^.]+)+$/.test(url.hostname)) return null;
  return url.origin;
}

/** The websites in what was typed or pasted, split at commas, semicolons, spaces and new lines. */
export function splitWebsites(text: string): string[] {
  return text.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
}

/** Adds what was typed to the list, each website once; `invalid` is what isn't a website address, as typed. */
export function addWebsites(current: string[], text: string): { websites: string[]; invalid: string[] } {
  const websites = [...current];
  const invalid: string[] = [];
  for (const item of splitWebsites(text)) {
    const origin = websiteOrigin(item);
    if (!origin) invalid.push(item);
    else if (!websites.includes(origin)) websites.push(origin);
  }
  return { websites, invalid };
}

/** A website as people say it: its host, without https:// or www. */
export function websiteName(origin: string): string {
  try {
    return new URL(origin).host.replace(/^www\./i, "");
  } catch {
    return origin;
  }
}

/**
 * The website a widget is mainly for: its first one other than the
 * dashboard's own address, which a new widget lists from the start, or else
 * its first one. Empty without websites.
 */
export function mainWebsite(websites: string[], dashboardOrigin = ""): string {
  return websites.find((website) => website !== dashboardOrigin) ?? websites[0] ?? "";
}

/** The business's own website among the widget's, where its code goes: empty when it lists only the dashboard's address. */
export function ownWebsite(websites: string[], dashboardOrigin = ""): string {
  return websites.find((website) => website !== dashboardOrigin) ?? "";
}

/** The name a widget gets when its name is left empty: its main website's. */
export function suggestedName(websites: string[], dashboardOrigin = ""): string {
  const website = mainWebsite(websites, dashboardOrigin);
  return website ? websiteName(website) : "";
}

export function draftFromRecord(record: WidgetRecord): WidgetDraft {
  return { name: record.label ?? "", websites: record.allowedOrigins, config: record.config ?? {}, receptionistId: null };
}

/** The config as Save sends it: titles and greetings trimmed, blank ones left out, as the chat shows them. */
export function cleanConfig(config: WidgetConfig): WidgetConfig {
  const next: WidgetConfig = { ...config };
  for (const field of ["title", "subtitle", "greeting"] as const) {
    const value = next[field]?.trim();
    if (value) next[field] = value;
    else delete next[field];
  }
  return next;
}

/** The config as it behaves: blank words, unticked boxes and empty groups dropped, keys in one order. */
function behaviour(value: unknown): unknown {
  if (value === false || value === null || value === undefined) return undefined;
  if (typeof value === "string") return value.trim() || undefined;
  if (Array.isArray(value)) return value.map(behaviour);
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, child]) => [key, behaviour(child)] as const)
      .filter(([, child]) => child !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return value;
}

/** Whether two configs make the same widget: a field typed and cleared again, or a box ticked and unticked, is no change. */
export function sameConfig(a: WidgetConfig, b: WidgetConfig): boolean {
  return JSON.stringify(behaviour(a) ?? {}) === JSON.stringify(behaviour(b) ?? {});
}

/** Whether the draft changes anything about the saved widget. `answering` is who answers its chats now. */
export function draftChanged(draft: WidgetDraft, saved: WidgetRecord, answering: string | null): boolean {
  const base = draftFromRecord(saved);
  return draft.name.trim() !== base.name.trim()
    || draft.websites.join("\n") !== base.websites.join("\n")
    || !sameConfig(draft.config, base.config)
    || (draft.receptionistId !== null && draft.receptionistId !== answering);
}

/** Whether two copies of a widget say the same about what the form edits. */
export function sameWidget(a: WidgetRecord, b: WidgetRecord): boolean {
  return (a.label ?? "") === (b.label ?? "")
    && a.allowedOrigins.join("\n") === b.allowedOrigins.join("\n")
    && sameConfig(a.config, b.config)
    && (a.receptionistId ?? null) === (b.receptionistId ?? null);
}

/** What Save sends for the draft. A name left empty becomes the main website's. */
export function savePayload(draft: WidgetDraft, answering: string | null, dashboardOrigin = ""): WidgetSave {
  const name = draft.name.trim() || suggestedName(draft.websites, dashboardOrigin);
  return {
    label: name || null,
    allowedOrigins: draft.websites,
    config: cleanConfig(draft.config),
    ...(draft.receptionistId && draft.receptionistId !== answering ? { receptionistId: draft.receptionistId } : {}),
  };
}

/** A new widget's look and options: the defaults, or a copy of another widget's. */
export function newWidgetConfig(source?: WidgetRecord | null): WidgetConfig {
  const defaults: WidgetConfig = {
    color: DEFAULT_COLOR,
    position: DEFAULT_POSITION,
    leadForm: { enabled: false, requireEmail: false, requirePhone: false, showBeforeChat: false },
    liveChat: { enabled: false },
  };
  return cleanConfig({ ...defaults, ...source?.config });
}

/** Whether visitors are asked for their details: after their first message, before the chat, or both. */
export function leadFormOn(config: WidgetConfig): boolean {
  return Boolean(config.leadForm?.enabled || config.leadForm?.showBeforeChat);
}

/** Turns the lead form on (after the first message), or off with everything it asked. */
export function withLeadForm(config: WidgetConfig, on: boolean): WidgetConfig {
  return {
    ...config,
    leadForm: on
      ? { ...config.leadForm, enabled: true }
      : { enabled: false, requireEmail: false, requirePhone: false, showBeforeChat: false },
  };
}

/** One of the lead form's choices ticked or unticked; the form stays on. */
export function withLeadFormChoice(config: WidgetConfig, choice: "requireEmail" | "requirePhone" | "showBeforeChat", checked: boolean): WidgetConfig {
  return { ...config, leadForm: { ...config.leadForm, enabled: true, [choice]: checked } };
}

/** The chat's language set to one of the dashboard's, or back to the visitor's own with anything else. */
export function withLocale(config: WidgetConfig, value: string): WidgetConfig {
  const next: WidgetConfig = { ...config };
  if (isInterfaceLocale(value)) next.localeOverride = value;
  else delete next.localeOverride;
  return next;
}

/** The widget as saved, from what the server answered, or from what was sent if it answered nothing. */
export function savedRecord(previous: WidgetRecord, sent: WidgetSave, answered?: Partial<WidgetRecord> | null): WidgetRecord {
  if (answered) return { ...previous, ...answered, key: answered.key ?? previous.key };
  return { ...previous, label: sent.label, allowedOrigins: sent.allowedOrigins, config: sent.config, receptionistId: sent.receptionistId ?? previous.receptionistId ?? null };
}
