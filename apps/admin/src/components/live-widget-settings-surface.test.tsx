// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { clearClients, copy, i18n, initI18n, openNewWidget, openWidget, saveButton, setup, widget, widgetLine } from "./widget-settings/widget-settings-testing";

vi.mock("./live-notification-settings-surface", () => ({ LiveNotificationSettingsSurface: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// Settings > Website widget: each widget folded to one line that opens its
// form in place, a New widget dialog that ends with the code to copy.

beforeAll(async () => {
  await initI18n();
});

afterEach(() => {
  cleanup();
  clearClients();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const chatCode = (key: string) => `<script src="${window.location.origin}/embed.js?key=${key}" data-widget-key="${key}" defer></script>`;
const talkCode = (key: string) => `<script src="${window.location.origin}/embed.js?key=${key}&mode=talk" data-widget-key="${key}" data-mode="talk" defer></script>`;
const LEAD_FORM_OFF = { enabled: false, requirePhone: false, requireEmail: false, showBeforeChat: false };

describe("the list of widgets", () => {
  it("folds each widget to one line with its status, main website and last use", async () => {
    const lastUsedAt = "2026-09-23T12:00:00.000Z";
    setup({ keys: [widget("w1", "Clinic site", { allowedOrigins: ["https://clinic.example", "https://www.clinic.example"], lastUsedAt }), widget("w2", "Booking page", { status: "disabled" })] });
    const line = widgetLine("Clinic site");
    expect(line.textContent).toContain(copy.status.active);
    // The first website, and how many more, which stays when a phone cuts the website short.
    expect(within(line).getByText("clinic.example")).toBeTruthy();
    expect(within(line).getByText("+1")).toBeTruthy();
    expect(line.textContent).toContain(`Used ${new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(lastUsedAt))}`);
    expect(widgetLine("Booking page").textContent).toContain(copy.status.disabled);
    expect(widgetLine("Booking page").textContent).toContain(copy.list.neverUsed);
    // No form shows until a line is opened.
    expect(screen.queryByLabelText(copy.fields.name)).toBeNull();
    const form = await openWidget("Clinic site");
    expect(within(form).getByLabelText(copy.fields.name)).toHaveProperty("value", "Clinic site");
    expect(line.getAttribute("aria-expanded")).toBe("true");
  });

  it("formats the last use in the dashboard's language", async () => {
    await i18n.changeLanguage("fr");
    try {
      const lastUsedAt = "2026-09-23T12:00:00.000Z";
      setup({ keys: [widget("w1", "Site", { lastUsedAt })] });
      expect(widgetLine("Site").textContent).toContain(`Utilisé le ${new Intl.DateTimeFormat("fr", { dateStyle: "medium" }).format(new Date(lastUsedAt))}`);
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("says when there are no widgets yet", () => {
    setup();
    expect(screen.getByText(copy.list.empty)).toBeTruthy();
    expect(screen.getByText(copy.list.emptyHint)).toBeTruthy();
  });

  it("shows the restricted notice and no New widget button while new widgets aren't issued, and still lets widgets change", async () => {
    setup({ issuanceEnabled: false, keys: [widget("w1", "Clinic site")] });
    expect(screen.getByText(copy.restricted.title)).toBeTruthy();
    expect(screen.queryByRole("button", { name: copy.list.new })).toBeNull();
    const form = await openWidget("Clinic site");
    expect(within(form).getByLabelText(copy.fields.name)).toHaveProperty("disabled", false);
  });

  it("lets people who aren't owners or admins see widgets and copy their code, but not change them", async () => {
    const { writeText } = setup({ role: "scheduler", keys: [widget("w1", "Clinic site")] });
    expect(screen.getByText(copy.list.readOnly)).toBeTruthy();
    expect(screen.queryByRole("button", { name: copy.list.new })).toBeNull();
    const form = await openWidget("Clinic site");
    expect(within(form).getByLabelText(copy.fields.name)).toHaveProperty("disabled", true);
    expect(within(form).queryByRole("button", { name: copy.actions.save })).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: copy.install.copy }));
    expect(writeText).toHaveBeenCalledWith(chatCode("wk_live_w1"));
  });
});

describe("changing a widget in its line", () => {
  it("saves only once something changed, and says so at both ends of the form", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    expect(saveButton(form)).toHaveProperty("disabled", true);
    await userEvent.type(within(form).getByLabelText(copy.fields.title), "Ask the clinic");
    expect(within(form).getAllByText(copy.list.unsaved)).toHaveLength(2);
    expect(widgetLine("Clinic site").textContent).toContain(copy.list.unsaved);
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]).toEqual({ label: "Clinic site", allowedOrigins: ["https://clinic.example"], config: { position: "bottom-right", title: "Ask the clinic", leadForm: LEAD_FORM_OFF, liveChat: { enabled: false } } });
    expect(await within(form).findAllByText(copy.actions.saved)).toHaveLength(2);
    expect(saveButton(form)).toHaveProperty("disabled", true);
    expect(widgetLine("Clinic site").textContent).not.toContain(copy.list.unsaved);
  });

  it("drops the changes on Cancel", async () => {
    setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    const name = within(form).getByLabelText(copy.fields.name);
    await userEvent.clear(name);
    await userEvent.type(name, "Front door");
    await userEvent.click(within(form).getAllByRole("button", { name: copy.actions.cancel })[1]!);
    expect(name).toHaveProperty("value", "Clinic site");
    expect(within(form).queryByText(copy.list.unsaved)).toBeNull();
  });

  it("keeps the changes while the line is closed, and asks before the page is left", async () => {
    setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    await userEvent.type(within(form).getByLabelText(copy.fields.subtitle), "Open weekdays");
    await userEvent.click(widgetLine("Clinic site"));
    expect(widgetLine("Clinic site").textContent).toContain(copy.list.unsaved);
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    const reopened = await openWidget("Clinic site");
    expect(within(reopened).getByLabelText(copy.fields.subtitle)).toHaveProperty("value", "Open weekdays");
  });

  it("names a widget after its main website when its name is cleared", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site", { allowedOrigins: ["https://www.clinic.example"] })] });
    const form = await openWidget("Clinic site");
    const name = within(form).getByLabelText(copy.fields.name);
    await userEvent.clear(name);
    expect(name).toHaveProperty("placeholder", "clinic.example");
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]).toMatchObject({ label: "clinic.example" });
    expect(await screen.findByRole("button", { name: /^clinic\.example/ })).toBeTruthy();
  });

  it("adds websites as chips, removes them, and explains what isn't a website", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    const input = within(form).getByLabelText(copy.fields.websites);
    await userEvent.type(input, "www.clinic.example/book{Enter}");
    expect(within(form).getByText("www.clinic.example")).toBeTruthy();
    await userEvent.type(input, "not-a-site{Enter}");
    expect(within(form).getByText("“not-a-site” isn't a website address. Type one like example.com.")).toBeTruthy();
    expect(input).toHaveProperty("value", "not-a-site");
    await userEvent.clear(input);
    await userEvent.click(within(form).getByRole("button", { name: "Remove clinic.example" }));
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]!.allowedOrigins).toEqual(["https://www.clinic.example"]);
  });

  it("adds a typed website on Save without Enter, and a pasted list one by one", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    const input = within(form).getByLabelText(copy.fields.websites);
    await userEvent.click(input);
    await userEvent.paste("a.example, b.example");
    expect(within(form).getByText("a.example")).toBeTruthy();
    await userEvent.type(input, "c.example");
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]!.allowedOrigins).toEqual(["https://clinic.example", "https://a.example", "https://b.example", "https://c.example"]);
  });

  it("changes the look: color, position and language", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    const color = within(form).getByLabelText(copy.fields.color);
    await userEvent.clear(color);
    await userEvent.type(color, "#112233");
    await userEvent.click(within(form).getByRole("button", { name: copy.positions.center }));
    await userEvent.selectOptions(within(form).getByLabelText(copy.fields.localeOverride), "fr");
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]!.config).toMatchObject({ color: "#112233", position: "bottom-center", localeOverride: "fr" });
    expect(within(form).getByRole("button", { name: copy.positions.center }).getAttribute("aria-pressed")).toBe("true");
  });

  it("turns live chat and the lead form on with its choices, and off again with them", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    expect(within(form).queryByRole("checkbox", { name: copy.fields.requireEmail })).toBeNull();
    await userEvent.click(within(form).getByRole("switch", { name: copy.fields.liveChat }));
    await userEvent.click(within(form).getByRole("switch", { name: copy.fields.leadForm }));
    await userEvent.click(within(form).getByRole("checkbox", { name: copy.fields.requireEmail }));
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]!.config).toMatchObject({ liveChat: { enabled: true }, leadForm: { enabled: true, requireEmail: true } });
    await userEvent.click(within(form).getByRole("switch", { name: copy.fields.leadForm }));
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(2));
    expect(bodies("PATCH")[1]!.config).toMatchObject({ leadForm: LEAD_FORM_OFF });
  });

  it("shows the code for the chat or the Talk button alone, and copies the one shown", async () => {
    const { writeText } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    expect(within(form).getByText(chatCode("wk_live_w1"))).toBeTruthy();
    expect(within(form).getByText(/each page on clinic\.example/)).toBeTruthy();
    await userEvent.click(within(form).getByRole("button", { name: copy.install.talk }));
    expect(within(form).getByText(talkCode("wk_live_w1"))).toBeTruthy();
    expect(within(form).queryByText(chatCode("wk_live_w1"))).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: copy.install.copy }));
    expect(writeText).toHaveBeenCalledWith(talkCode("wk_live_w1"));
    expect(within(form).getByRole("button", { name: copy.install.copied })).toBeTruthy();
  });

  it("explains why an older widget has no code", async () => {
    setup({ keys: [widget("w1", "Older", { key: null })] });
    const form = await openWidget("Older");
    expect(within(form).getByText(copy.install.noCode)).toBeTruthy();
    expect(within(form).queryByRole("button", { name: copy.install.copy })).toBeNull();
  });

  it("pauses and resumes a widget", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    await userEvent.click(within(form).getAllByRole("button", { name: copy.actions.pause })[0]!);
    await waitFor(() => expect(bodies("PATCH")).toEqual([{ status: "disabled" }]));
    expect(await within(form).findByText(copy.actions.pausedNote)).toBeTruthy();
    expect(widgetLine("Clinic site").textContent).toContain(copy.status.disabled);
    await userEvent.click(within(form).getAllByRole("button", { name: copy.actions.resume })[1]!);
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(2));
    expect(bodies("PATCH")[1]).toEqual({ status: "active" });
    await waitFor(() => expect(within(form).queryByText(copy.actions.pausedNote)).toBeNull());
  });

  it("revokes a widget only after asking, then keeps it under Show revoked", async () => {
    const { bodies } = setup({ keys: [widget("w1", "Clinic site"), widget("w2", "Old store")] });
    const form = await openWidget("Old store");
    await userEvent.click(within(form).getAllByRole("button", { name: copy.actions.revoke })[0]!);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Revoke Old store?")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: copy.actions.keep }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(bodies("PATCH")).toHaveLength(0);

    await userEvent.click(within(form).getAllByRole("button", { name: copy.actions.revoke })[1]!);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: copy.actions.revokeConfirm }));
    await waitFor(() => expect(bodies("PATCH")).toEqual([{ status: "revoked" }]));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Old store/ })).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Show 1 revoked widget" }));
    // Its line comes back as it was left, open.
    const revoked = await screen.findByRole("region", { name: /^Old store/ });
    expect(widgetLine("Old store").textContent).toContain(copy.status.revoked);
    expect(within(revoked).getByText(copy.actions.revokedNote)).toBeTruthy();
    expect(within(revoked).queryByRole("button", { name: copy.actions.save })).toBeNull();
  });
});

describe("New widget", () => {
  it("lists the deployment's address, names the widget after the business's own website, then shows its code", async () => {
    const { bodies, writeText } = setup({ defaultOrigin: "https://dashboard.example" });
    const dialog = await openNewWidget();
    expect(within(dialog).getByText("dashboard.example")).toBeTruthy();
    await userEvent.type(within(dialog).getByLabelText(copy.fields.websites), "shop.example{Enter}");
    expect(within(dialog).getByLabelText(copy.fields.name)).toHaveProperty("placeholder", "shop.example");
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
    expect(await within(dialog).findByText(copy.created.title)).toBeTruthy();
    expect(bodies("POST")[0]).toEqual({ label: "shop.example", allowedOrigins: ["https://dashboard.example", "https://shop.example"], config: { color: "#0f766e", position: "bottom-right", leadForm: { enabled: false, requireEmail: false, requirePhone: false, showBeforeChat: false }, liveChat: { enabled: false } } });
    expect(within(dialog).getByText("Copy its code and paste it into shop.example. You can copy it again any time from the widget's settings.")).toBeTruthy();
    expect(within(dialog).getByText(chatCode("wk_live_created1"))).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: copy.install.copy }));
    expect(writeText).toHaveBeenCalledWith(chatCode("wk_live_created1"));
    await userEvent.click(within(dialog).getByRole("button", { name: copy.install.talk }));
    expect(within(dialog).getByText(talkCode("wk_live_created1"))).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: copy.created.done }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(widgetLine("shop.example")).toBeTruthy();
  });

  it("keeps the name typed, and starts empty again the next time", async () => {
    const { bodies } = setup();
    let dialog = await openNewWidget();
    await userEvent.type(within(dialog).getByLabelText(copy.fields.name), "Front desk chat");
    await userEvent.type(within(dialog).getByLabelText(copy.fields.websites), "clinic.example{Enter}");
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
    await within(dialog).findByText(copy.created.title);
    expect(bodies("POST")[0]).toMatchObject({ label: "Front desk chat", allowedOrigins: ["https://clinic.example"] });
    await userEvent.click(within(dialog).getByRole("button", { name: copy.created.done }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    dialog = await openNewWidget();
    expect(within(dialog).getByLabelText(copy.fields.name)).toHaveProperty("value", "");
    expect(within(dialog).queryByText("clinic.example")).toBeNull();
  });

  it("won't create a widget without a website", async () => {
    const { bodies } = setup();
    const dialog = await openNewWidget();
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
    expect(within(dialog).getByText(copy.fields.websitesEmpty)).toBeTruthy();
    expect(bodies("POST")).toHaveLength(0);
  });

  it("starts from another widget's look and options when asked", async () => {
    const config = { color: "#1d4ed8", position: "bottom-left" as const, title: "123 Oak Street", leadForm: { enabled: true, requireEmail: true }, liveChat: { enabled: true } };
    const { bodies } = setup({ keys: [widget("w1", "Oak Street", { config }), widget("w2", "Retired", { status: "revoked", key: null })] });
    const dialog = await openNewWidget();
    const startFrom = within(dialog).getByLabelText(copy.create.startFrom);
    expect(within(startFrom).queryByRole("option", { name: "A copy of Retired" })).toBeNull();
    await userEvent.selectOptions(startFrom, "w1");
    await userEvent.type(within(dialog).getByLabelText(copy.fields.websites), "pine.example{Enter}");
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
    await within(dialog).findByText(copy.created.title);
    expect(bodies("POST")[0]).toMatchObject({ label: "pine.example", config });
  });

  it("opens the new widget's line to change its look and options", async () => {
    setup();
    const dialog = await openNewWidget();
    await userEvent.type(within(dialog).getByLabelText(copy.fields.websites), "shop.example{Enter}");
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
    await within(dialog).findByText(copy.created.title);
    await userEvent.click(within(dialog).getByRole("button", { name: copy.created.customize }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const form = await screen.findByRole("region", { name: /^shop\.example/ });
    expect(within(form).getByLabelText(copy.fields.title)).toBeTruthy();
    expect(widgetLine("shop.example").getAttribute("aria-expanded")).toBe("true");
  });
});
