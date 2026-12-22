import { NextResponse } from "next/server";

import { hasMinimumRole, listTextReplyReceptionistsInTransaction, loadTextReplyModeInTransaction, onlineWhatsAppNumberInTransaction, requireBusinessMembership, saveTextReplyModeInTransaction, saveTextReplyReceptionistInTransaction, textsFromCanadianNumberInTransaction } from "@lobbystack/domain";
import { isTextReplyMode, isUuid, type TextReplyMode } from "@lobbystack/shared";

import { asApiResponse, jsonError, readJson, withOperatorTransaction } from "@/lib/api-helpers";
import { requireRepliesEnabled, whatsappRepliesEnabled } from "@/lib/text-replies-setting";

export const dynamic = "force-dynamic";

// The business's Answer texts setting (docs/roadmap/sms-ai-replies.md): off,
// or always, when the receptionist answers the texts people send the
// business's number; and, while it's on, whether each receptionist answers
// the texts that come to it (migration 0189). Answer WhatsApp
// (docs/features/whatsapp.md) is here too: GET gives it with the business's
// number once one is online, and PUT saves it with channel: "whatsapp".
// Every member can read them; owners and admins change them. Both answer 404
// while the deployment answers neither (AI_TEXT_REPLIES_ENABLED,
// AI_WHATSAPP_REPLIES_ENABLED), and PUT for a setting whose own switch is
// off. GET also says whether the business texts from a Canadian local number
// of its own, the only kind replies to texts go out from in phase 1: AI
// settings explains, and keeps Answer texts from going on, without one. PUT
// saves either way, and the reply job stays quiet (business_number) until the
// business has one.

/** What PUT takes: the business's setting, for texts or for WhatsApp, or one receptionist's. */
type TextReplyChange = { mode: TextReplyMode; channel?: "whatsapp" } | { receptionistId: string; answers: boolean };

function readChange(body: unknown): TextReplyChange | null {
  if (typeof body !== "object" || body === null) return null;
  const { mode, channel, receptionistId, answers, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length || (channel !== undefined && channel !== "whatsapp")) return null;
  if (receptionistId === undefined && answers === undefined) return isTextReplyMode(mode) ? { mode, ...(channel ? { channel } : {}) } : null;
  return mode === undefined && channel === undefined && typeof receptionistId === "string" && isUuid(receptionistId) && typeof answers === "boolean" ? { receptionistId, answers } : null;
}

export async function GET(request: Request) {
  try {
    requireRepliesEnabled();
    return NextResponse.json(await withOperatorTransaction(request, async ({ session, businessId, tx }) => {
      const membership = await requireBusinessMembership(tx, { userId: session.user.id, businessId });
      const whatsappNumber = whatsappRepliesEnabled() ? await onlineWhatsAppNumberInTransaction(tx, { businessId }) : null;
      return {
        mode: await loadTextReplyModeInTransaction(tx, { businessId }),
        canEdit: hasMinimumRole(membership.role, "business_admin"),
        canadianNumber: await textsFromCanadianNumberInTransaction(tx, { businessId }),
        whatsapp: whatsappNumber ? { mode: await loadTextReplyModeInTransaction(tx, { businessId, channel: "whatsapp" }), number: whatsappNumber } : null,
        receptionists: await listTextReplyReceptionistsInTransaction(tx, { businessId }),
      };
    }));
  } catch (error) { return asApiResponse(error); }
}

export async function PUT(request: Request) {
  try {
    requireRepliesEnabled();
    const change = readChange(await readJson(request));
    if (!change) return jsonError("Send mode: off or always, with channel: whatsapp for Answer WhatsApp, or a receptionistId with answers: true or false.", 400, "text_reply_settings_invalid");
    if ("mode" in change) requireRepliesEnabled([change.channel ?? "sms"]);
    return NextResponse.json(await withOperatorTransaction(request, async ({ session, businessId, tx }) => {
      const audit = { actorUserId: session.user.id };
      // keptWithTeam: the text conversations the team was answering, which stay with it.
      if ("mode" in change) return { ...await saveTextReplyModeInTransaction(tx, { businessId, ...change, audit }), canEdit: true };
      const saved = await saveTextReplyReceptionistInTransaction(tx, { businessId, ...change, audit });
      if (!saved.ok) throw saved.reason === "archived" ? jsonError("Restore the receptionist first.", 409, "receptionist_archived") : jsonError("Receptionist not found.", 404, "receptionist_not_found");
      return { receptionistId: change.receptionistId, answers: saved.answers, keptWithTeam: saved.keptWithTeam, canEdit: true };
    }, { minimumRole: "business_admin" }));
  } catch (error) { return asApiResponse(error); }
}
