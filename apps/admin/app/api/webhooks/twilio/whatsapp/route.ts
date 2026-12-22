import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import type { z } from "zod";

import { twilioInboundMedia, twilioWhatsAppInboundSchema } from "@lobbystack/contracts";
import { receiveInboundWhatsApp } from "@lobbystack/domain";
import { isWhatsAppRepliesEnabled, parseWhatsAppAddress } from "@lobbystack/shared";
import { resolveTwilioWebhookUrl, validateTwilioSignature } from "@lobbystack/providers/twilio/webhookSecurity";
import { logEvent } from "@lobbystack/telemetry/node";
import { getAppDatabase } from "@/lib/api-helpers";
import { createWorkerDomainContext } from "@/lib/domain-context";
import { failedTwilioWebhook, invalidTwilioWebhook, twilioMessageSid } from "@/lib/twilio-webhook-failure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE = "/api/webhooks/twilio/whatsapp";
// A message's form is a few kilobytes, and anyone can post one until its signature is checked.
const MAX_BODY_BYTES = 256 * 1024;

/** This route's public address, which Twilio signs: beside the texts' own, TWILIO_SMS_WEBHOOK_URL. */
function publicAddress(): string | undefined {
  const texts = process.env.TWILIO_SMS_WEBHOOK_URL;
  return texts ? new URL(ROUTE, texts).toString() : undefined;
}

/** The message's words, with the place it shares, if any, on a line of its own: Twilio sends a place beside the words, not in them. */
function messageBody(message: z.infer<typeof twilioWhatsAppInboundSchema>): string {
  if (!message.Latitude || !message.Longitude) return message.Body;
  const [place, point] = [[message.Label, message.Address].filter(Boolean).join(", "), `${message.Latitude}, ${message.Longitude}`];
  return [message.Body, `📍 ${place ? `${place} (${point})` : point}`].filter(Boolean).join("\n");
}

function answered(): NextResponse {
  return new NextResponse("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>", { status: 200, headers: { "content-type": "text/xml" } });
}

/**
 * A WhatsApp message to one of the deployment's numbers
 * (docs/features/whatsapp.md). Checked, refused and reported as a text is on
 * the route beside it.
 */
export async function POST(request: Request) {
  let messageSid: string | undefined;
  try {
    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return new NextResponse("Payload too large", { status: 413 });
    const rawBody = await request.text();
    if (Buffer.byteLength(rawBody) > MAX_BODY_BYTES) return new NextResponse("Payload too large", { status: 413 });
    const params = Object.fromEntries(new URLSearchParams(rawBody));
    if (!validateTwilioSignature({ authToken: process.env.TWILIO_AUTH_TOKEN, signatureHeader: request.headers.get("x-twilio-signature"), url: resolveTwilioWebhookUrl(request.url, publicAddress()), params })) return new NextResponse("Unauthorized", { status: 401 });
    messageSid = twilioMessageSid(params);
    const parsed = twilioWhatsAppInboundSchema.safeParse(params);
    if (!parsed.success) return invalidTwilioWebhook(parsed.error, { route: ROUTE, messageSid });
    const message = parsed.data;
    const providerMessageId = message.MessageSid ?? message.SmsSid;
    const [from, to, user] = [parseWhatsAppAddress(message.From), parseWhatsAppAddress(message.To), parseWhatsAppAddress(message.ExternalUserId)];
    const number = to && "phone" in to ? to.phone : undefined;
    // An address WhatsApp doesn't have, as of a text sent here by mistake: Twilio's console and the log show the refusal.
    if (!from || !number) return invalidTwilioWebhook({ issues: [...(from ? [] : ["From"]), ...(number ? [] : ["To"])].map((field) => ({ path: [field] })) }, { route: ROUTE, messageSid });
    if (!providerMessageId) return answered();
    const resolved = await getAppDatabase().db.execute<{ business_id: string | null }>(sql`select app.resolve_business_by_whatsapp_number(${number}) as business_id`);
    const businessId = resolved.rows[0]?.business_id;
    if (!businessId) {
      // The operator links a WhatsApp number by hand, so one nobody linked, or a closed business's, is said here: nothing else shows the message.
      logEvent("warn", "ops.twilio.whatsapp_unlinked", { route: ROUTE, ...(messageSid ? { messageSid } : {}) });
      return answered();
    }
    await receiveInboundWhatsApp(createWorkerDomainContext(), {
      businessId,
      providerMessageId,
      from,
      ...(user && "userId" in user ? { userId: user.userId } : {}),
      ...(message.ProfileName ? { profileName: message.ProfileName } : {}),
      to: number,
      body: messageBody(message),
      media: twilioInboundMedia(params),
      // Kept until the business is deleted, so without the words or who wrote them, which expire with the message.
      payload: { To: message.To, MessageSid: providerMessageId, ...(message.NumMedia !== undefined ? { NumMedia: message.NumMedia } : {}) },
      // Off, the message still reaches Messages and alerts the team.
      replies: isWhatsAppRepliesEnabled(process.env),
    });
    return answered();
  } catch (error) {
    return failedTwilioWebhook(error, { route: ROUTE, operation: "twilio.whatsapp", messageSid });
  }
}
