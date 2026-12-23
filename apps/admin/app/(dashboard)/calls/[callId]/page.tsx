import { LiveCallDetailSurface } from "@/components/live-call-detail-surface";
import { packagesEnabled } from "@/lib/packages-setting";
import { whatsappRepliesEnabled } from "@/lib/text-replies-setting";

export default async function CallDetailPage({ params }: { params: Promise<{ callId: string }> }) {
  const { callId } = await params;
  return <LiveCallDetailSurface callId={callId} packages={packagesEnabled()} whatsapp={whatsappRepliesEnabled()} />;
}
