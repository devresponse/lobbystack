import { LivePackageEditor } from "@/components/packages/live-package-editor";
import { anyRepliesEnabled } from "@/lib/text-replies-setting";

export default async function AgentPackagePage({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  return <LivePackageEditor packageId={packageId} textReplies={anyRepliesEnabled()} />;
}
