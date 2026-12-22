import type { DatabaseTransaction } from "@lobbystack/db";
import { isChannelRepliesEnabled, type ApiTextReplyReceptionist, type ApiTextReplySettings, type ApiTextReplySettingsUpdate, type ApiTextReplySettingsUpdated, type TextChannel, type TextReplyMode } from "@lobbystack/shared";

import type { DomainContext } from "../context";
import { listTextReplyReceptionistsInTransaction, saveTextReplyReceptionistInTransaction } from "../textReplies/receptionists";
import { loadTextReplyModeInTransaction, saveTextReplyModeInTransaction, textsFromCanadianNumberInTransaction } from "../textReplies/settings";
import { onlineWhatsAppNumberInTransaction } from "../whatsapp/senders";
import { conflict, notFound, PublicApiError } from "./errors";
import { callerAudit, inBusiness, type ApiCaller } from "./operations";

// Answer texts and Answer WhatsApp in the v1 API
// (docs/roadmap/sms-ai-replies.md, docs/features/whatsapp.md): GET and PATCH
// /text-reply-settings, and MCP's get_ and update_text_reply_settings. The
// admin answers 404 before these run while the deployment answers neither
// channel; one it doesn't answer reads as off here, and changing it is a 404.
// A change goes through the dashboard's own functions, which record who made
// it and leave with the team the conversations it was answering; and, as AI
// settings won't, turning Answer texts on is refused until the business texts
// from a Canadian local number, the only kind replies go out from, and Answer
// WhatsApp until it has a WhatsApp number online. One PATCH changes the modes,
// then each receptionist named, all or nothing.

async function receptionistsForApi(tx: DatabaseTransaction, businessId: string): Promise<ApiTextReplyReceptionist[]> {
  return (await listTextReplyReceptionistsInTransaction(tx, { businessId })).map((receptionist) => ({
    receptionist_id: receptionist.receptionistId,
    name: receptionist.name,
    is_default: receptionist.isDefault,
    answers: receptionist.answers,
  }));
}

/** Both settings as the API gives them; a channel the deployment doesn't answer reads as off. */
async function settingsForApi(tx: DatabaseTransaction, businessId: string): Promise<ApiTextReplySettings> {
  const modeOf = async (channel: TextChannel): Promise<TextReplyMode> => isChannelRepliesEnabled(channel, process.env) ? await loadTextReplyModeInTransaction(tx, { businessId, channel }) : "off";
  return {
    mode: await modeOf("sms"),
    canadian_number: await textsFromCanadianNumberInTransaction(tx, { businessId }),
    whatsapp_mode: await modeOf("whatsapp"),
    whatsapp_number: isChannelRepliesEnabled("whatsapp", process.env) ? await onlineWhatsAppNumberInTransaction(tx, { businessId }) : null,
    receptionists: await receptionistsForApi(tx, businessId),
  };
}

const settingOf = {
  sms: { off: "AI replies to texts are off on this deployment.", needs: "Answer texts needs a Canadian local number of the business's own, since replies go out only from one. Find one with POST /phone-numbers/search." },
  whatsapp: { off: "AI replies on WhatsApp are off on this deployment.", needs: "Answer WhatsApp needs a WhatsApp number of the business's own, which the deployment's operator connects." },
} satisfies Record<TextChannel, { off: string; needs: string }>;

/** The business's Answer texts and Answer WhatsApp settings, the numbers they need, and each receptionist's own switch. */
export async function getTextReplySettingsForApi(context: DomainContext, caller: ApiCaller): Promise<ApiTextReplySettings> {
  return await inBusiness(context, caller, async (tx) => await settingsForApi(tx, caller.businessId));
}

/**
 * Turns Answer texts and Answer WhatsApp on or off, and switches
 * receptionists' own texts. What already is changes nothing. Turning one on
 * without the number it needs is a 409, as is an archived receptionist; one
 * the business doesn't have is a 404, as is a channel the deployment doesn't
 * answer.
 */
export async function updateTextReplySettingsForApi(context: DomainContext, caller: ApiCaller, input: ApiTextReplySettingsUpdate): Promise<ApiTextReplySettingsUpdated> {
  return await inBusiness(context, caller, async (tx) => {
    const businessId = caller.businessId;
    const audit = callerAudit(caller);
    const before = await settingsForApi(tx, businessId);
    const changes = [
      { channel: "sms", mode: input.mode, was: before.mode, number: before.canadian_number },
      { channel: "whatsapp", mode: input.whatsapp_mode, was: before.whatsapp_mode, number: before.whatsapp_number !== null },
    ] as const;
    let keptWithTeam = 0;
    for (const { channel, mode, was, number } of changes) {
      if (mode === undefined) continue;
      if (!isChannelRepliesEnabled(channel, process.env)) throw new PublicApiError(404, "not_found", settingOf[channel].off);
      if (was === "off" && mode !== "off" && !number) throw conflict(settingOf[channel].needs);
      keptWithTeam += (await saveTextReplyModeInTransaction(tx, { businessId, mode, channel, audit })).keptWithTeam;
    }
    for (const change of input.receptionists ?? []) {
      const saved = await saveTextReplyReceptionistInTransaction(tx, { businessId, receptionistId: change.receptionist_id, answers: change.answers, audit });
      if (!saved.ok) throw saved.reason === "archived" ? conflict(`Restore receptionist ${change.receptionist_id} first.`) : notFound(`Receptionist ${change.receptionist_id}`);
      keptWithTeam += saved.keptWithTeam;
    }
    return { ...await settingsForApi(tx, businessId), kept_with_team: keptWithTeam };
  });
}
