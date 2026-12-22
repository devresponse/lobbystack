import { getTextReplySettingsForApi, PublicApiError, updateTextReplySettingsForApi } from "@lobbystack/domain";
import { apiTextReplySettingsUpdateSchema } from "@lobbystack/shared";

import { anyRepliesEnabled } from "../text-replies-setting";
import { data, handleApiRequest, readApiBody } from "./http";

// The v1 Answer texts operations (docs/roadmap/sms-ai-replies.md), which
// routes.ts binds into `v1` with every other operation: read the settings,
// Answer WhatsApp's included, under business:read, and turn them on or off
// under business:write. While AI_TEXT_REPLIES_ENABLED and
// AI_WHATSAPP_REPLIES_ENABLED are off, both answer 404 not_found after the
// key's own checks, as the dashboard's own route does.

function requireOn(): void {
  if (!anyRepliesEnabled()) throw new PublicApiError(404, "not_found", "AI replies to texts are off on this deployment.");
}

export const textReplyRoutes = {
  getTextReplySettings: (request: Request) => handleApiRequest(request, "getTextReplySettings", async ({ context, caller }) => {
    requireOn();
    return { body: data(await getTextReplySettingsForApi(context, caller)) };
  }),
  updateTextReplySettings: (request: Request) => handleApiRequest(request, "updateTextReplySettings", async ({ context, caller }) => {
    requireOn();
    return { body: data(await updateTextReplySettingsForApi(context, caller, await readApiBody(request, apiTextReplySettingsUpdateSchema))) };
  }),
};
