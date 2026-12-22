import { LiveNotificationSettingsSurface } from "@/components/live-notification-settings-surface";
import { packagesEnabled } from "@/lib/packages-setting";
import { anyRepliesEnabled, whatsappRepliesEnabled } from "@/lib/text-replies-setting";

export const dynamic = "force-dynamic";

/** The person's own alerts; the info package row shows only where PACKAGES_ENABLED is on, and the failed reply's where AI_TEXT_REPLIES_ENABLED or AI_WHATSAPP_REPLIES_ENABLED is; the alerts WhatsApp chats send say so where the second is. */
export default function NotificationsPage() { return <LiveNotificationSettingsSurface packages={packagesEnabled()} textReplies={anyRepliesEnabled()} whatsapp={whatsappRepliesEnabled()} />; }
