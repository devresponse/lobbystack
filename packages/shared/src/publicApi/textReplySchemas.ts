import { z } from "zod";

import { MAX_RECEPTIONISTS_PER_REQUEST } from "../receptionists";
import { textReplyModes } from "../textReplies";
import { id } from "./primitives";

// Whether the receptionist answers the texts people send the business's
// number, in the v1 API (docs/roadmap/sms-ai-replies.md): GET and PATCH
// /text-reply-settings, the dashboard's Answer texts and Answer WhatsApp
// (docs/features/whatsapp.md) on AI settings, and each receptionist's Answer
// its texts (migration 0189). Both answer 404 while the deployment's
// AI_TEXT_REPLIES_ENABLED and AI_WHATSAPP_REPLIES_ENABLED are off, as if they
// weren't there, as the dashboard shows nothing of it then.

const mode = z.enum(textReplyModes).describe("off: the team answers every text, as before this setting. always: the receptionists answer texts from Canadian phones, at any hour, each unless its own switch is off (receptionists), the team is in the conversation, the texter opted out, a cap is reached or the business's AI replies are used up. Then the team gets its usual alert instead.");

const whatsappMode = z.enum(textReplyModes).describe("The same choice for the business's WhatsApp number (whatsapp_number). off: the team answers every WhatsApp message. always: the receptionists answer them as mode has them answer texts, in the 24 hours after a customer's last message, from Canadian and US numbers. off wherever the deployment doesn't answer WhatsApp.");

const answers = z.boolean().describe("Whether it answers the texts, and the WhatsApp messages, that come to it while mode, or whatsapp_mode, is always: those sent to its number, and, for the default receptionist, to a number without a receptionist of its own or whose receptionist is paused or archived. false leaves them to the team, as mode off does. true for a receptionist nobody switched off.");

export const apiTextReplyReceptionistSchema = z.object({
  receptionist_id: id,
  name: z.string(),
  is_default: z.boolean(),
  answers,
}).describe("A receptionist that isn't archived, and whether it answers its texts.");

export const apiTextReplySettingsSchema = z.object({
  mode,
  canadian_number: z.boolean().describe("Whether the business texts from a Canadian local number of its own, the only kind replies go out from. Without one the receptionist stays quiet whatever mode says, and turning the setting on is a 409."),
  whatsapp_mode: whatsappMode,
  whatsapp_number: z.string().nullable().describe("The business's WhatsApp number, in E.164 form, which the deployment's operator connects. Null without one that is online, where turning whatsapp_mode on is a 409, and wherever the deployment doesn't answer WhatsApp."),
  receptionists: z.array(apiTextReplyReceptionistSchema).describe("Every receptionist that isn't archived, the default first, then in the order the dashboard lists them."),
}).describe("Whether the receptionists answer the texts and WhatsApp messages people send the business's number: Answer texts and Answer WhatsApp on the dashboard's AI settings, and each receptionist's Answer its texts.");

export const apiTextReplySettingsUpdateSchema = z.strictObject({
  mode: mode.optional(),
  whatsapp_mode: whatsappMode.optional(),
  receptionists: z.array(z.strictObject({ receptionist_id: id, answers }))
    .min(1)
    .max(MAX_RECEPTIONISTS_PER_REQUEST)
    .refine((list) => new Set(list.map((entry) => entry.receptionist_id)).size === list.length, { message: "Name each receptionist once." })
    .optional()
    .describe("Receptionists to switch on or off, each named once; the others stay as they are. An unknown receptionist is a 404 and an archived one a 409, and then nothing in the request changes."),
}).refine((value) => value.mode !== undefined || value.whatsapp_mode !== undefined || value.receptionists !== undefined, { message: "Send mode, whatsapp_mode or receptionists." })
  .describe("Turns Answer texts or Answer WhatsApp on or off for the business, switches receptionists' own texts, or several of these: mode first, then whatsapp_mode, then the receptionists, all or nothing.");

export const apiTextReplySettingsUpdatedSchema = apiTextReplySettingsSchema.extend({
  kept_with_team: z.number().int().min(0).describe("How many open text and WhatsApp conversations stayed with the team because this turned a setting, or a receptionist, on: those a team member wrote in during the last 12 hours, as if they took them over then. The receptionist answers them again after Resume AI in Messages, or a text after 12 hours with no message from the team. 0 for any other change."),
}).describe("Answer texts and Answer WhatsApp after the change.");

export type ApiTextReplyReceptionist = z.infer<typeof apiTextReplyReceptionistSchema>;
export type ApiTextReplySettings = z.infer<typeof apiTextReplySettingsSchema>;
export type ApiTextReplySettingsUpdate = z.infer<typeof apiTextReplySettingsUpdateSchema>;
export type ApiTextReplySettingsUpdated = z.infer<typeof apiTextReplySettingsUpdatedSchema>;
