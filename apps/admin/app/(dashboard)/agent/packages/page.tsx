import { LivePackagesSurface } from "@/components/live-packages-surface";
import { anyRepliesEnabled } from "@/lib/text-replies-setting";

export default function AgentPackagesPage() { return <LivePackagesSurface textReplies={anyRepliesEnabled()} />; }
