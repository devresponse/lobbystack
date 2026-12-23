import { LiveContactsSurface } from "@/components/live-contacts-surface";
import { whatsappRepliesEnabled } from "@/lib/text-replies-setting";

export default function ContactsPage() {
  return <LiveContactsSurface whatsapp={whatsappRepliesEnabled()} />;
}
