import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/components/live-packages-surface", () => ({ LivePackagesSurface: () => null }));
vi.mock("@/components/packages/live-package-editor", () => ({ LivePackageEditor: () => null }));
vi.mock("@/components/packages/live-package-sent-surface", () => ({ LivePackageSentSurface: () => null }));

import AgentPackagePage from "./[packageId]/page";
import AgentPackagesPage from "./page";
import AgentPackagesSentPage from "./sent/page";

afterEach(() => { vi.unstubAllEnvs(); });

it.each([
  { texts: "false", whatsapp: "false", named: false },
  { texts: "true", whatsapp: "false", named: true },
  // A WhatsApp chat gives a package's link as a text does, and counts as one in the Sent log.
  { texts: "false", whatsapp: "true", named: true },
])("names texts on the packages pages only where the receptionist answers texts ($texts) or WhatsApp ($whatsapp)", async ({ texts, whatsapp, named }) => {
  vi.stubEnv("AI_TEXT_REPLIES_ENABLED", texts);
  vi.stubEnv("AI_WHATSAPP_REPLIES_ENABLED", whatsapp);
  const pages = [AgentPackagesPage(), AgentPackagesSentPage(), await AgentPackagePage({ params: Promise.resolve({ packageId: "package-1" }) })];
  expect(pages.map((page) => (page as ReactElement<{ textReplies: boolean }>).props.textReplies)).toEqual([named, named, named]);
});
