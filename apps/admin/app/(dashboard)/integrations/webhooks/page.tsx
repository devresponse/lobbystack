import { LiveWebhooksSurface } from "@/components/live-webhooks-surface";
import { packagesEnabled } from "@/lib/packages-setting";
import { whatsappRepliesEnabled } from "@/lib/text-replies-setting";

export const dynamic = "force-dynamic";

export default function IntegrationsWebhooksPage() {
  return <LiveWebhooksSurface packages={packagesEnabled()} whatsapp={whatsappRepliesEnabled()} />;
}
