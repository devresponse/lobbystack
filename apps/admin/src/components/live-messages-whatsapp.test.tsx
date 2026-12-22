// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveMessagesSurface } from "./live-messages-surface";
import { formatDateTime } from "@/lib/locale";
import { testNavigation } from "@/lib/navigation-testing";
import { createRecordedBrowserTelemetry } from "@/lib/telemetry-testing";

// WhatsApp chats in Messages (docs/features/whatsapp.md): their filter and
// mark, how far each message got, until when the team may write, and why it
// can't once it can't.

const telemetryRef = vi.hoisted(() => ({ current: null as ReturnType<typeof createRecordedBrowserTelemetry> | null }));
vi.mock("@/components/product-analytics", () => ({ useTelemetry: () => telemetryRef.current!.telemetry }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "en" }, t: (key: string, options?: { time?: string }) => options?.time ? `${key} ${options.time}` : key }) }));
vi.mock("@/lib/realtime-query", () => ({ subscribeRealtimeQuery: () => () => {} }));
vi.mock("next/navigation", async () => (await import("@/lib/navigation-testing")).nextNavigationMock);

const clients: QueryClient[] = [];
beforeEach(() => {
  telemetryRef.current = createRecordedBrowserTelemetry();
  vi.stubGlobal("localStorage", { getItem: () => "en", setItem: vi.fn() });
  vi.stubGlobal("EventSource", class { addEventListener() {} close() {} });
});
afterEach(() => { cleanup(); clients.forEach((client) => client.clear()); clients.length = 0; vi.unstubAllGlobals(); vi.restoreAllMocks(); testNavigation.reset(); });

type Row = Record<string, unknown>;
const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
const customer = { conversationId: "chat", contactName: "Ada Chatter", contactPhone: "+14375550134", visitorName: null, visitorEmail: null, channel: "whatsapp", conversationStatus: "open", automationState: "ai_active", teamRequestedAt: null };
const message = (id: string, body: string, direction: "inbound" | "outbound", values: Row = {}): Row => ({ ...customer, id, messageChannel: "whatsapp", body, direction, status: direction === "inbound" ? "received" : "delivered", createdAt: hourAgo, ...values });
const question = message("m1", "Are you open Saturday?", "inbound");

/** The inbox with one conversation, its thread as the server gives it on each load, and the server's answer to a reply. */
function show(latest: Row, thread: Row | ((loads: number) => Row), options: { whatsapp?: boolean; post?: () => Response } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  clients.push(client);
  client.setQueryData(["businesses"], { businesses: [{ businessId: "business", active: true }] });
  let loads = 0;
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") return options.post?.() ?? Response.json({ messageId: "sent" }, { status: 201 });
    if (new URL(url, "http://admin.test").searchParams.get("conversationId")) return Response.json(typeof thread === "function" ? thread(loads++) : thread);
    return Response.json({ messages: [latest], hasNext: false, whatsapp: options.whatsapp ?? true });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<QueryClientProvider client={client}><LiveMessagesSurface /></QueryClientProvider>);
  return fetchMock;
}

const openChat = async (name: RegExp = /Ada Chatter/) => await userEvent.click(await screen.findByRole("button", { name }));

describe("WhatsApp chats in the list", () => {
  it("carry WhatsApp's mark, and have a filter once the business has a number there", async () => {
    const fetchMock = show(question, { messages: [question], textReplies: true, smsReplyHold: null });
    expect(within(await screen.findByRole("button", { name: /Ada Chatter/ })).getByTitle("common:channels.whatsapp")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "common:channels.whatsapp" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("&channel=whatsapp&"), expect.anything()));
  });

  it("show the first letters of a name that starts with an emoji whole", async () => {
    const boss = { ...question, contactName: "👑 Kim" };
    show(boss, { messages: [boss] });
    expect(within(await screen.findByRole("button", { name: /Kim/ })).getByText("👑K")).toBeTruthy();
  });

  it("have no filter while the business has no number there", async () => {
    show({ ...question, channel: "sms", messageChannel: "sms" }, { messages: [question] }, { whatsapp: false });
    const row = await screen.findByRole("button", { name: /Ada Chatter/ });
    expect(within(row).queryByTitle("common:channels.whatsapp")).toBeNull();
    expect(screen.queryByRole("button", { name: "common:channels.whatsapp" })).toBeNull();
  });
});

describe("an open WhatsApp chat", () => {
  it("names the channel, says how far each message got, and has the receptionist's controls", async () => {
    show(question, { messages: [question, message("m2", "Yes, from 9 to 1.", "outbound", { status: "read", aiGenerated: true }), message("m3", "Ask for Sam.", "outbound")], textReplies: true, smsReplyHold: null });
    await openChat();
    expect(await screen.findByText("common:channels.whatsapp · +14375550134")).toBeTruthy();
    expect((await screen.findByText("Yes, from 9 to 1.")).parentElement!.textContent).toContain("page.statusRead");
    expect(screen.getByText("Ask for Sam.").parentElement!.textContent).toContain("page.statusDelivered");
    expect(screen.getByRole("button", { name: "page.takeOver" })).toBeTruthy();
  });

  it("names only the channel for a customer who hides their number", async () => {
    show({ ...question, contactPhone: null }, { messages: [{ ...question, contactPhone: null }], textReplies: true, smsReplyHold: null });
    await openChat();
    expect((await screen.findByText("common:channels.whatsapp", { selector: "p" }))).toBeTruthy();
  });

  it("says why a message came blank, in the chat and in the list", async () => {
    const blank = message("m1", "", "inbound", { media: [] });
    show(blank, { messages: [blank, message("m2", "We're open until 5.", "outbound")], textReplies: true, smsReplyHold: null });
    await openChat(/Ada Chatter.*page\.whatsappBlank/);
    expect((await screen.findAllByText("page.whatsappBlank")).length).toBe(2);
  });

  it("says until when the team may write, from the customer's last message, and sends the reply on WhatsApp", async () => {
    const earlier = message("m0", "Hello", "inbound", { createdAt: new Date(Date.now() - 5 * 60 * 60_000).toISOString() });
    const fetchMock = show(question, { messages: [earlier, question, message("m2", "Yes, from 9 to 1.", "outbound", { createdAt: new Date().toISOString() })], textReplies: true, smsReplyHold: null });
    await openChat();
    const until = formatDateTime(new Date(Date.parse(hourAgo) + 24 * 60 * 60_000), "en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    expect(await screen.findByText(`page.whatsappWindow ${until}`)).toBeTruthy();

    await userEvent.type(screen.getByPlaceholderText("page.composerPlaceholderWhatsapp"), "Come at 10.");
    await userEvent.click(screen.getByRole("button", { name: "page.send" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/messages?businessId=business", expect.objectContaining({ method: "POST", body: JSON.stringify({ conversationId: "chat", body: "Come at 10.", channel: "whatsapp" }) })));
  });

  // The server closes it by its own clock, which the team member's computer may run ahead of.
  it.each([["right", 0], ["five minutes fast", 5 * 60_000]])("loads the chat again as its 24 hours end, on a clock that's %s, so it takes no reply from then on", async (_clock, ahead) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const end = Date.now() + 60 * 60_000 + ahead;
      const late = message("m1", "Are you open Saturday?", "inbound", { createdAt: new Date(end - ahead - 24 * 60 * 60_000).toISOString() });
      show(late, () => ({ messages: [late], textReplies: true, smsReplyHold: Date.now() < end ? null : "window_closed" }));
      fireEvent.click(await screen.findByRole("button", { name: /Ada Chatter/ }));
      expect(await screen.findByText(/page\.whatsappWindow/)).toBeTruthy();

      await act(async () => { await vi.advanceTimersByTimeAsync(58 * 60_000 + ahead); });
      expect(screen.queryByText("page.smsHold.windowClosed")).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60_000); });
      expect(await screen.findByText("page.smsHold.windowClosed")).toBeTruthy();
      expect(screen.queryByText(/page\.whatsappWindow/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says when a reply is longer than a message may be, and sends it once it's shorter", async () => {
    const fetchMock = show(question, { messages: [question], textReplies: true, smsReplyHold: null });
    await openChat();
    const box = await screen.findByPlaceholderText("page.composerPlaceholderWhatsapp");
    fireEvent.change(box, { target: { value: "a".repeat(1_601) } });
    expect(screen.getByText("page.replyTooLong")).toBeTruthy();
    expect((screen.getByRole("button", { name: "page.send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(box.closest("form")!);
    expect(fetchMock).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "POST" }));

    // Spaces around it aren't sent, so they don't count.
    fireEvent.change(box, { target: { value: ` ${"a".repeat(1_600)} ` } });
    expect(screen.queryByText("page.replyTooLong")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "page.send" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/messages?businessId=business", expect.objectContaining({ method: "POST" })));
  });

  it.each([["sms", "page.composerPlaceholderSms", true], ["web_chat", "page.composerPlaceholderWeb", false]])("refuses a reply that long by text, and not in a website chat (%s)", async (channel, placeholder, refused) => {
    const latest = { ...question, channel, messageChannel: channel };
    show(latest, { messages: [latest], textReplies: false, smsReplyHold: null });
    await openChat();
    fireEvent.change(await screen.findByPlaceholderText(placeholder), { target: { value: "a".repeat(1_601) } });
    expect(screen.queryByText("page.replyTooLong") !== null).toBe(refused);
    expect((screen.getByRole("button", { name: "page.send" }) as HTMLButtonElement).disabled).toBe(refused);
  });

  it("says the 24 hours are over, and takes no reply", async () => {
    show(question, { messages: [question], textReplies: true, smsReplyHold: "window_closed" });
    await openChat();
    expect(await screen.findByText("page.smsHold.windowClosed")).toBeTruthy();
    expect(screen.queryByText(/page\.whatsappWindow/)).toBeNull();
    expect((screen.getByPlaceholderText("page.whatsappHoldPlaceholder") as HTMLInputElement).disabled).toBe(true);
  });

  it("says in WhatsApp's words why a message failed or a reply was refused", async () => {
    show(question, (loads) => ({ messages: [question, message("m2", "We can see you Friday.", "outbound", { status: "failed", failureReason: "rejected" })], textReplies: true, smsReplyHold: loads === 0 ? null : "opted_out" }), { post: () => Response.json({ error: "This contact asked for no more WhatsApp messages.", code: "sms_opted_out" }, { status: 409 }) });
    const { toast } = await import("sonner");
    const toastError = vi.spyOn(toast, "error");
    await openChat();
    expect((await screen.findByText("We can see you Friday.")).parentElement!.textContent).toContain("page.whatsappHold.rejected");

    await userEvent.type(screen.getByPlaceholderText("page.composerPlaceholderWhatsapp"), "Still there?");
    await userEvent.click(screen.getByRole("button", { name: "page.send" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("page.whatsappHold.optedOut"));
    expect(await screen.findByText("page.whatsappHold.optedOut")).toBeTruthy();
  });
});

describe("someone on WhatsApp who asked for a person", () => {
  const waiting = { ...question, automationState: "human_handoff", teamRequestedAt: hourAgo };

  it("is marked waiting, with what happens next and until when the team may answer", async () => {
    show(waiting, { messages: [waiting], textReplies: true, smsReplyHold: null });
    await openChat(/Ada Chatter.*page\.waitingBadge/);
    expect(await screen.findByText("page.whatsappWaitingDescription")).toBeTruthy();
    expect(screen.getByText("page.textWaitingTitle")).toBeTruthy();
    expect(screen.getByText(/page\.whatsappWindow/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "page.joinChat" })).toBeNull();
  });

  it("says the 24 hours are over in place of asking for an answer nobody can send", async () => {
    show(waiting, { messages: [waiting], textReplies: true, smsReplyHold: "window_closed" });
    await openChat(/Ada Chatter.*page\.waitingBadge/);
    expect(await screen.findByText("page.smsHold.windowClosed")).toBeTruthy();
    expect(screen.queryByText("page.whatsappWaitingDescription")).toBeNull();
  });
});
