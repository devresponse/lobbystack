import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { webhookEndpoints, webhookEvents } from "@lobbystack/db";
import { apiTextSchema, apiWebhookEventSchemas } from "@lobbystack/shared";

import { updateContactForApi } from "../publicApi/contacts";
import { getTextForApi } from "../publicApi/texts";
import { encryptWebhookSecret, generateWebhookSecret } from "../publicApi/webhookTransport";
import { markSmsSent, updateSmsDeliveryStatus } from "../sms";
import { asOwner, asWorker, minutesAgo, rollbackTest, seedWhatsAppShop, vancouverNumber, whatsappTestClient, whatsappUserId } from "./fixtures.testing";

// WhatsApp messages in the v1 API and its webhooks (docs/features/whatsapp.md):
// GET /texts/{id} and the text.received and text.sent events carry them as
// they carry texts, naming the channel.

const client = whatsappTestClient();
afterAll(async () => { await client?.pool.end(); });

const sid = () => `SM${randomUUID().replaceAll("-", "")}`;

describe.skipIf(!client)("WhatsApp messages in the v1 API", () => {
  it("sends text.received and text.sent for them, and reads each one with its channel", async () => {
    await rollbackTest(client!, async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const caller = { businessId: shop.businessId, apiKeyId: randomUUID() };
      await asOwner(tx);
      await tx.insert(webhookEndpoints).values({ businessId: shop.businessId, url: `https://hooks.example.com/${randomUUID()}`, events: ["text.received", "text.sent"], status: "enabled", encryptedSecret: encryptWebhookSecret(generateWebhookSecret()) });
      const events = async () => {
        await asOwner(tx);
        return await tx.select({ type: webhookEvents.type, payload: webhookEvents.payload }).from(webhookEvents).where(eq(webhookEvents.businessId, shop.businessId));
      };
      const read = async (id: string) => {
        await asWorker(tx);
        return await getTextForApi({ db: shop.db }, caller, id);
      };

      const customer = vancouverNumber();
      const received = await shop.receive({ from: customer, body: "Are you open Saturday?" });
      const [first] = await events();
      expect(first!.type).toBe("text.received");
      expect(apiWebhookEventSchemas["text.received"].parse(first!.payload).data).toMatchObject({ id: received.messageId, channel: "whatsapp", contact_phone: customer, direction: "inbound", sent_by: "customer", body: "Are you open Saturday?", status: "received" });

      const [conversation] = await shop.conversations();
      const reply = await shop.write(conversation!.id);
      await shop.send(reply);
      const twilioSid = sid();
      await asWorker(tx);
      await markSmsSent({ db: shop.db }, { businessId: shop.businessId, messageId: reply, providerMessageId: twilioSid });
      await updateSmsDeliveryStatus({ db: shop.db }, { businessId: shop.businessId, messageId: reply, providerMessageId: twilioSid, providerStatus: "read" });
      const sent = (await events()).filter((event) => event.type === "text.sent");
      expect(sent).toHaveLength(1);
      expect(apiWebhookEventSchemas["text.sent"].parse(sent[0]!.payload).data).toMatchObject({ id: reply, channel: "whatsapp", direction: "outbound", sent_by: "team", status: "sent" });
      // Only WhatsApp says a message was read.
      const text = await read(reply);
      expect(apiTextSchema.parse(text)).toEqual(text);
      expect(text).toMatchObject({ channel: "whatsapp", status: "read" });

      // Read before the sending job records that Twilio took it, a message still went out, once.
      const quick = await shop.write(conversation!.id, "See you Saturday.");
      await shop.send(quick);
      const quickSid = sid();
      await updateSmsDeliveryStatus({ db: shop.db }, { businessId: shop.businessId, messageId: quick, providerMessageId: quickSid, providerStatus: "read" });
      await markSmsSent({ db: shop.db }, { businessId: shop.businessId, messageId: quick, providerMessageId: quickSid });
      const again = (await events()).filter((event) => event.type === "text.sent").map((event) => apiWebhookEventSchemas["text.sent"].parse(event.payload).data);
      expect(again.filter((data) => data.id === quick)).toEqual([expect.objectContaining({ body: "See you Saturday.", status: "read" })]);
    });
  });

  it("gives no number for a customer who hides theirs", async () => {
    await rollbackTest(client!, async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const chat = await shop.chat({ from: whatsappUserId(), at: minutesAgo(3) });
      await asWorker(tx);
      expect(await getTextForApi({ db: shop.db }, { businessId: shop.businessId, apiKeyId: randomUUID() }, chat.messageId)).toMatchObject({ channel: "whatsapp", contact_id: chat.contactId, contact_phone: null });
    });
  });

  it("forgets a customer's profile name when their name is cleared, as someone who asks for their data to go wants", async () => {
    await rollbackTest(client!, async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      await shop.receive({ from: vancouverNumber(), profileName: "Ana \u{1F338}" });
      const [ana] = await shop.contacts();
      expect(ana).toMatchObject({ name: "Ana \u{1F338}", profileName: "Ana \u{1F338}" });
      const update = async (input: Parameters<typeof updateContactForApi>[3]) => {
        await asWorker(tx);
        await updateContactForApi({ db: shop.db }, { businessId: shop.businessId, apiKeyId: randomUUID() }, ana!.id, input);
        return (await shop.contacts())[0];
      };
      // Another name leaves the profile's on file, which tells one a person gave.
      expect(await update({ name: "Ana Lopez" })).toMatchObject({ name: "Ana Lopez", profileName: "Ana \u{1F338}" });
      // The same name is the business's once the business gives it, so no booking replaces it.
      expect(await update({ name: "Ana \u{1F338}" })).toMatchObject({ name: "Ana \u{1F338}", profileName: null });
      expect(await update({ name: null })).toMatchObject({ name: null, profileName: null });
    });
  });

  it("refuses a number typed in for a customer who hides theirs, which would get their replies and pass for proof of who they are", async () => {
    await rollbackTest(client!, async (tx) => {
      const shop = await seedWhatsAppShop(tx);
      const update = async (contactId: string, input: Parameters<typeof updateContactForApi>[3]) => {
        await asWorker(tx);
        return await updateContactForApi({ db: shop.db }, { businessId: shop.businessId, apiKeyId: randomUUID() }, contactId, input);
      };
      const hidden = await shop.chat({ from: whatsappUserId() });
      await expect(update(hidden.contactId, { name: "Lee", phone: vancouverNumber() })).rejects.toMatchObject({ status: 409, code: "conflict", message: "This contact hides their number on WhatsApp. Create another contact for the phone number." });
      expect(await update(hidden.contactId, { name: "Lee" })).toMatchObject({ name: "Lee", phone: null });
      expect(await shop.send(await shop.write(hidden.conversationId))).toMatchObject({ ok: true, to: `whatsapp:${hidden.from}` });
      // Anyone else's can still change.
      const [shown, phone] = [await shop.chat(), vancouverNumber()];
      expect(await update(shown.contactId, { phone })).toMatchObject({ phone });
    });
  });
});
