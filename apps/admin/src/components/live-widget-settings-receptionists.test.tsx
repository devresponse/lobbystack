// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { clearClients, copy, initI18n, openNewWidget, openWidget, pickReceptionist, receptionist, saveButton, setup, widget } from "./widget-settings/widget-settings-testing";

vi.mock("./live-notification-settings-surface", () => ({ LiveNotificationSettingsSurface: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// Who answers each widget: the "Receptionist" dropdown in the New widget
// dialog and in each widget's form, shown only while the business has several.

beforeAll(async () => {
  await initI18n();
});

afterEach(() => {
  cleanup();
  clearClients();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const FRONT_DESK = receptionist("00000000-0000-4000-8000-0000000000a1", "Front desk", { isDefault: true, knowledgeScope: "all" });
const KITSILANO = receptionist("00000000-0000-4000-8000-0000000000a2", "Kitsilano clinic", { sortOrder: 1 });
const BILLING = receptionist("00000000-0000-4000-8000-0000000000a3", "Billing", { status: "paused", sortOrder: 2 });
const ARCHIVED_ID = "00000000-0000-4000-8000-0000000000a9";
const RECEPTIONISTS = [FRONT_DESK, KITSILANO, BILLING];

/** Fills in the New widget dialog's website, the one thing it needs. */
async function newWidgetFor(website: string): Promise<HTMLElement> {
  const dialog = await openNewWidget();
  await userEvent.type(within(dialog).getByLabelText(copy.fields.websites), `${website}{Enter}`);
  return dialog;
}

async function create(dialog: HTMLElement) {
  await userEvent.click(within(dialog).getByRole("button", { name: copy.create.action }));
}

describe("who answers a widget", () => {
  it("asks nothing while the business has one receptionist", async () => {
    setup({ receptionists: [FRONT_DESK], keys: [widget("k1", "Clinic site")] });
    const dialog = await openNewWidget();
    expect(within(dialog).queryByRole("combobox", { name: /^Receptionist/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: copy.create.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const form = await openWidget("Clinic site");
    expect(within(form).queryByRole("combobox", { name: /^Receptionist/ })).toBeNull();
    expect(screen.queryByText(/go to the receptionist you pick/)).toBeNull();
  });

  it("starts a new widget with the default receptionist and says what the choice does", async () => {
    setup({ receptionists: RECEPTIONISTS });
    const dialog = await openNewWidget();
    expect(within(dialog).getByRole("combobox", { name: "Receptionist Front desk" })).toBeTruthy();
    expect(within(dialog).getByText("Chats and calls from this widget go to the receptionist you pick. While it's paused, Front desk answers them.")).toBeTruthy();
  });

  it("leaves a new widget with whoever is the default unless the owner picks another receptionist", async () => {
    const { bodies } = setup({ receptionists: RECEPTIONISTS });
    const dialog = await newWidgetFor("clinic.example");
    await create(dialog);
    await within(dialog).findByText(copy.created.title);
    expect(bodies("POST")[0]).not.toHaveProperty("receptionistId");
  });

  it("creates a widget for the receptionist picked", async () => {
    const { bodies } = setup({ receptionists: RECEPTIONISTS });
    const dialog = await newWidgetFor("clinic.example/kitsilano");
    await pickReceptionist(dialog, "Kitsilano clinic");
    await create(dialog);
    await within(dialog).findByText(copy.created.title);
    expect(bodies("POST")[0]).toMatchObject({ allowedOrigins: ["https://clinic.example"], receptionistId: KITSILANO.id });
  });

  it("doesn't name the default explicitly when the owner picks another receptionist and then the default again", async () => {
    const { bodies } = setup({ receptionists: RECEPTIONISTS });
    const dialog = await newWidgetFor("clinic.example");
    await pickReceptionist(dialog, "Kitsilano clinic");
    await pickReceptionist(dialog, "Front desk");
    await create(dialog);
    await within(dialog).findByText(copy.created.title);
    expect(bodies("POST")[0]).not.toHaveProperty("receptionistId");
  });

  it("explains a refused receptionist in the dashboard's language instead of the server's words", async () => {
    setup({ receptionists: RECEPTIONISTS, refuseCreate: { status: 409, body: { error: "An archived receptionist can't answer. Restore it first.", code: "receptionist_archived" } } });
    const dialog = await newWidgetFor("clinic.example");
    await pickReceptionist(dialog, "Kitsilano clinic");
    await create(dialog);
    expect(await within(dialog).findByText("That receptionist was archived. Refresh the page and pick another one.")).toBeTruthy();
    expect(screen.queryByText("An archived receptionist can't answer. Restore it first.")).toBeNull();
  });

  it("names who answers each widget, the default for a widget that names nobody", async () => {
    setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Clinic site"), widget("k2", "Kitsilano page", { receptionistId: KITSILANO.id })] });
    expect(within(await openWidget("Clinic site")).getByRole("combobox", { name: "Receptionist Front desk" })).toBeTruthy();
    expect(within(await openWidget("Kitsilano page")).getByRole("combobox", { name: "Receptionist Kitsilano clinic" })).toBeTruthy();
  });

  it("sends the receptionist with Save only when the owner picked another one", async () => {
    const { bodies } = setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Clinic site")] });
    const form = await openWidget("Clinic site");
    await userEvent.type(within(form).getByLabelText(copy.fields.subtitle), "Open weekdays");
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]).not.toHaveProperty("receptionistId");
    await pickReceptionist(form, "Kitsilano clinic");
    expect(saveButton(form)).toHaveProperty("disabled", false);
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(2));
    expect(bodies("PATCH")[1]).toMatchObject({ label: "Clinic site", receptionistId: KITSILANO.id });
    expect(await within(form).findAllByText(copy.actions.saved)).toHaveLength(2);
    expect(within(form).getByRole("combobox", { name: "Receptionist Kitsilano clinic" })).toBeTruthy();
  });

  it("says who answers for a paused receptionist, and for one that was archived", async () => {
    setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Billing portal", { receptionistId: BILLING.id }), widget("k2", "Old store", { receptionistId: ARCHIVED_ID })] });
    expect(within(await openWidget("Billing portal")).getByText("Billing is paused, so Front desk answers for now.")).toBeTruthy();
    const archived = await openWidget("Old store");
    expect(within(archived).getByRole("combobox", { name: "Receptionist Choose a receptionist" })).toBeTruthy();
    expect(within(archived).getByText("The receptionist chosen here was archived, so Front desk answers. Pick another one.")).toBeTruthy();
  });

  it("moves a widget off an archived receptionist, even to the default", async () => {
    const { bodies } = setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Old store", { receptionistId: ARCHIVED_ID })] });
    const form = await openWidget("Old store");
    await pickReceptionist(form, "Front desk");
    await userEvent.click(saveButton(form));
    await waitFor(() => expect(bodies("PATCH")).toHaveLength(1));
    expect(bodies("PATCH")[0]).toMatchObject({ receptionistId: FRONT_DESK.id });
  });

  it("asks nothing for a revoked widget", async () => {
    setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Retired site", { status: "revoked", key: null })] });
    await userEvent.click(screen.getByRole("button", { name: "Show 1 revoked widget" }));
    const form = await openWidget("Retired site");
    expect(within(form).queryByRole("combobox", { name: /^Receptionist/ })).toBeNull();
  });

  it("explains a refused change to who answers a widget", async () => {
    setup({ receptionists: RECEPTIONISTS, keys: [widget("k1", "Clinic site")], refusePatch: { status: 404, body: { error: "The widget key was not found.", code: "widget_key_not_found" } } });
    const form = await openWidget("Clinic site");
    await pickReceptionist(form, "Kitsilano clinic");
    await userEvent.click(saveButton(form));
    expect(await within(form).findByRole("alert")).toHaveProperty("textContent", "That isn't there any more. Refresh the page.");
    expect(within(form).getAllByText("That isn't there any more. Refresh the page.")).toHaveLength(2);
  });

  it("shows who answers as text to people who can't change it", async () => {
    setup({ role: "scheduler", receptionists: RECEPTIONISTS, keys: [widget("k1", "Kitsilano page", { receptionistId: KITSILANO.id })] });
    const form = await openWidget("Kitsilano page");
    expect(within(form).queryByRole("combobox", { name: /^Receptionist/ })).toBeNull();
    expect(within(form).getByText("Kitsilano clinic")).toBeTruthy();
  });
});
