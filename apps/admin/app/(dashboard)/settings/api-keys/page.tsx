import { LiveApiKeysSurface } from "@/components/live-api-keys-surface";
import { packagesEnabled } from "@/lib/packages-setting";

export const dynamic = "force-dynamic";

export default function SettingsApiKeysPage() {
  return <LiveApiKeysSurface packages={packagesEnabled()} />;
}
