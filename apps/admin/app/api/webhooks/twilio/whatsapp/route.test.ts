import { createHmac } from "node:crypto";

import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ execute: vi.fn(), inbound: vi.fn(), report: vi.fn() }));
vi.mock("@lobbystack/db", () => ({}));
vi.mock("@lobbystack/domain", () => ({ receiveInboundWhatsApp: mocks.inbound }));
vi.mock("@/lib/api-helpers", () => ({ getAppDatabase: () => ({ db: { execute: mocks.execute } }) }));
vi.mock("@/lib/domain-context", () => ({ createWorkerDomainContext: () => ({}) }));
vi.mock("@/lib/error-reporting", () => ({ reportServerError: mocks.report }));
import { POST } from "./route";

// A customer's WhatsApp message, as Twilio posts it (docs/features/whatsapp.md).

const SID = `SM${"0123456789abcdef".repeat(2)}`;
const ENDPOINT = "https://admin.example.invalid/api/webhooks/twilio/whatsapp";
const TOKEN = "twilio-auth-token-fixture";
const EMPTY = "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>";
const message = { MessageSid: SID, From: "whatsapp:+14165550100", To: "whatsapp:+14165550123", Body: "Are you open Sunday?" };

/** Signs the form as Twilio does: the address it posts to, then every field and its value in the fields' order. */
function signed(fields: Record<string, string>, address = ENDPOINT, requested = address): Request {
  const signature = createHmac("sha1", TOKEN).update(address + Object.keys(fields).sort().map((key) => key + fields[key]).join("")).digest("base64");
  return new Request(requested, { method: "POST", body: new URLSearchParams(fields), headers: { "x-twilio-signature": signature } });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TWILIO_AUTH_TOKEN", TOKEN);
  vi.stubEnv("TWILIO_SMS_WEBHOOK_URL", "");
  vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "");
  mocks.execute.mockResolvedValue({ rows: [{ business_id: "business" }] });
  mocks.inbound.mockResolvedValue({ messageId: "message", duplicate: false });
});
afterEach(() => vi.unstubAllEnvs());

it("hands a message to the business whose number it was sent to, with the customer's number, ID and profile name", async () => {
  const response = await POST(signed({ ...message, ProfileName: "Ana Sol", WaId: "14165550100", ExternalUserId: "whatsapp:CA.1A2B3C", NumMedia: "0" }));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/xml");
  expect(await response.text()).toBe(EMPTY);
  expect(mocks.inbound).toHaveBeenCalledExactlyOnceWith({}, {
    businessId: "business", providerMessageId: SID, from: { phone: "+14165550100" }, userId: "CA.1A2B3C", profileName: "Ana Sol", to: "+14165550123", body: "Are you open Sunday?", media: [], replies: false,
    // Nothing deletes the event, so it holds neither the words nor who wrote them.
    payload: { To: "whatsapp:+14165550123", MessageSid: SID, NumMedia: 0 },
  });
});

it("knows a customer who hides their number by their WhatsApp ID", async () => {
  await POST(signed({ ...message, From: "whatsapp:BR.9Z8Y7X", ExternalUserId: "whatsapp:BR.9Z8Y7X" }));
  expect(mocks.inbound).toHaveBeenCalledWith({}, expect.objectContaining({ from: { userId: "BR.9Z8Y7X" }, userId: "BR.9Z8Y7X" }));
});

it("lets the receptionist answer only with AI_WHATSAPP_REPLIES_ENABLED on, whatever the texts' switch says", async () => {
  vi.stubEnv("AI_TEXT_REPLIES_ENABLED", "true");
  await POST(signed(message));
  expect(mocks.inbound).toHaveBeenLastCalledWith({}, expect.objectContaining({ replies: false }));
  vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", "true");
  await POST(signed(message));
  expect(mocks.inbound).toHaveBeenLastCalledWith({}, expect.objectContaining({ replies: true }));
});

it("hands on a picture or a voice note by its SID at Twilio, and keeps no address in the payload", async () => {
  const media = `ME${"c3".repeat(16)}`;
  const { Body: _words, ...wordless } = message;
  await POST(signed({ ...wordless, NumMedia: "1", MediaUrl0: `https://api.twilio.com/2010-04-01/Accounts/AC${"ab".repeat(16)}/Messages/${SID}/Media/${media}`, MediaContentType0: "audio/ogg; codecs=opus" }));
  expect(mocks.inbound).toHaveBeenCalledWith({}, expect.objectContaining({ body: "", media: [{ sid: media, contentType: "audio/ogg" }] }));
  expect(JSON.stringify(mocks.inbound.mock.calls[0]![1].payload)).not.toContain("http");
});

it("writes a place the customer shared as words, since it comes with none", async () => {
  const { Body: _words, ...wordless } = message;
  const bodyOf = async (fields: Record<string, string>) => {
    mocks.inbound.mockClear();
    await POST(signed({ ...wordless, ...fields }));
    return mocks.inbound.mock.calls[0]![1].body as string;
  };
  expect(await bodyOf({ Body: "", Latitude: "49.2827", Longitude: "-123.1207", Label: "Robson Square", Address: "800 Robson St, Vancouver" })).toBe("📍 Robson Square, 800 Robson St, Vancouver (49.2827, -123.1207)");
  expect(await bodyOf({ Latitude: "49.2827", Longitude: "-123.1207" })).toBe("📍 49.2827, -123.1207");
  // Words of their own stay as they are.
  expect(await bodyOf({ Body: "Meet me here", Latitude: "49.2827", Longitude: "-123.1207" })).toBe("Meet me here\n📍 49.2827, -123.1207");
});

it("checks Twilio's signature against this route beside the texts' public address, whatever address the request reached", async () => {
  vi.stubEnv("TWILIO_SMS_WEBHOOK_URL", "https://app.example.invalid/api/webhooks/twilio/sms");
  const inside = "http://internal:3000/api/webhooks/twilio/whatsapp";
  expect((await POST(signed(message, "https://app.example.invalid/api/webhooks/twilio/whatsapp", inside))).status).toBe(200);
  expect(mocks.inbound).toHaveBeenCalledOnce();
  expect((await POST(signed(message, inside))).status).toBe(401);
  expect((await POST(new Request(ENDPOINT, { method: "POST", body: new URLSearchParams(message) }))).status).toBe(401);
  expect(mocks.inbound).toHaveBeenCalledOnce();
  expect(mocks.execute).toHaveBeenCalledOnce();
});

it("refuses a form far larger than any message before reading it, since anyone can post one", async () => {
  const declared = signed(message);
  declared.headers.set("content-length", String(300 * 1024));
  const read = vi.spyOn(declared.body!, "getReader");
  expect((await POST(declared)).status).toBe(413);
  expect(read).not.toHaveBeenCalled();
  expect((await POST(signed({ ...message, Extra: "x".repeat(257 * 1024) }))).status).toBe(413);
  expect(mocks.execute).not.toHaveBeenCalled();
});

it("stops reading a form that doesn't say how long it is at the same length, so none fills the server's memory", async () => {
  let sent = 0;
  const cancel = vi.fn();
  const form = new ReadableStream<Uint8Array>({ pull: (controller) => { sent += 1; if (sent > 100) controller.close(); else controller.enqueue(new Uint8Array(64 * 1024)); }, cancel });
  expect((await POST(new Request(ENDPOINT, { method: "POST", body: form, duplex: "half" } as RequestInit))).status).toBe(413);
  expect(cancel).toHaveBeenCalled();
  expect(sent).toBeLessThan(10);
});

it("answers without saving anything when no business has the number, and says so in the log", async () => {
  mocks.execute.mockResolvedValue({ rows: [{ business_id: null }] });
  const { response, line } = await warned(message, "ops.twilio.whatsapp_unlinked");
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(EMPTY);
  expect(mocks.inbound).not.toHaveBeenCalled();
  expect(JSON.parse(line)).toMatchObject({ route: "/api/webhooks/twilio/whatsapp", messageSid: SID });
  for (const secret of ["+14165550100", "Sunday"]) expect(line).not.toContain(secret);
});

it("answers 503 with an error ID when the message can't be saved, and reports it by message SID", async () => {
  const failure = new Error("database unavailable");
  mocks.inbound.mockRejectedValue(failure);
  const response = await POST(signed(message));
  expect(response.status).toBe(503);
  expect(response.headers.get("retry-after")).toBe("60");
  const { errorId } = await response.json() as { errorId: string };
  await vi.waitFor(() => expect(mocks.report).toHaveBeenCalledExactlyOnceWith(failure, { operation: "twilio.whatsapp", errorId, route: "/api/webhooks/twilio/whatsapp", messageSid: SID }));
});

/** What the route answers a signed message, and the warning of that name it leaves in the log. */
async function warned(fields: Record<string, string>, event: string): Promise<{ response: Response; line: string }> {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const response = await POST(signed(fields));
    return { response, line: warn.mock.calls.map(([value]) => String(value)).find((value) => value.includes(event))! };
  } finally {
    warn.mockRestore();
  }
}

/** The answer to a signed message the route can't read, and its warning. */
async function refused(fields: Record<string, string>): Promise<{ status: number; errorId: string; line: string }> {
  const { response, line } = await warned(fields, "ops.twilio.webhook_invalid");
  const { errorId } = await response.json() as { errorId: string };
  return { status: response.status, errorId, line };
}

it("answers 400 to a signed message the schema refuses, naming the fields refused but never their values", async () => {
  const { To: _to, ...noNumber } = message;
  const { status, errorId, line } = await refused({ ...noNumber, Body: "Call me at +14165550177" });
  expect(status).toBe(400);
  expect(JSON.parse(line)).toMatchObject({ route: "/api/webhooks/twilio/whatsapp", errorId, fields: ["To"], messageSid: SID });
  for (const secret of ["+14165550100", "+14165550177"]) expect(line).not.toContain(secret);
  expect(mocks.inbound).not.toHaveBeenCalled();
});

it("answers 400 to an address that isn't WhatsApp's, as of a text sent here by mistake, so no message is lost unseen", async () => {
  const { status, errorId, line } = await refused({ ...message, From: "+14165550100", To: "+14165550123" });
  expect(status).toBe(400);
  expect(JSON.parse(line)).toMatchObject({ route: "/api/webhooks/twilio/whatsapp", errorId, fields: ["From", "To"], messageSid: SID });
  expect(line).not.toContain("+14165550100");
  // The business's side is always a number, and a customer's ID starts with their country.
  expect(JSON.parse((await refused({ ...message, To: "whatsapp:CA.1A2B3C" })).line)).toMatchObject({ fields: ["To"] });
  expect(JSON.parse((await refused({ ...message, From: "whatsapp:someone" })).line)).toMatchObject({ fields: ["From"] });
  expect(mocks.execute).not.toHaveBeenCalled();
  expect(mocks.inbound).not.toHaveBeenCalled();
});
