import { LivePackageSentSurface } from "@/components/packages/live-package-sent-surface";
import { anyRepliesEnabled } from "@/lib/text-replies-setting";

export default function AgentPackagesSentPage() { return <LivePackageSentSurface textReplies={anyRepliesEnabled()} />; }
