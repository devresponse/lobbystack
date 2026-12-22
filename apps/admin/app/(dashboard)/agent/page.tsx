import { LiveAgentBasicSettingsSurface } from "@/components/live-agent-basic-settings-surface";
import { textRepliesEnabled, whatsappRepliesEnabled } from "@/lib/text-replies-setting";

/** AI settings; Answer texts and the SMS instructions show only where AI_TEXT_REPLIES_ENABLED is on, and Answer WhatsApp where AI_WHATSAPP_REPLIES_ENABLED is. */
export default function AgentPage() { return <LiveAgentBasicSettingsSurface textReplies={textRepliesEnabled()} whatsappReplies={whatsappRepliesEnabled()} />; }
