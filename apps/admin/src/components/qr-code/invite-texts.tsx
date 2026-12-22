import { useTranslation } from "react-i18next";

import type { TextChannel } from "@lobbystack/shared";

import { phoneDisplay } from "@/lib/public-profile-page";

import type { PublicProfileSettingsResponse } from "../live-public-profile-settings-surface";
import { Checkbox } from "../ui/checkbox";
import { Field, FieldContent, FieldDescription, FieldLabel } from "../ui/field";
import type { EntryLinkView } from "./qr-links";

// The sign card's Invite texts box (docs/features/public-profile-and-qr.md):
// the sign prints the number the receptionist answers texts at, under the
// call to scan, with the link's code when it is a link's sign. Off until the
// owner ticks it, so a sign printed before looks the same; like the rest of
// the sign, the choice isn't saved. Invite WhatsApp messages does the same for
// the business's WhatsApp number (docs/features/whatsapp.md).

/**
 * The number a sign may invite texts to, as it prints it: none where the
 * receptionist doesn't answer texts, or on an external link's sign, which no
 * receptionist answers. The number is always a Canadian local one, so a
 * business with no country on its address writes it as Canadians do. For the
 * channel "whatsapp", the business's number there.
 */
export function signTextNumber(view: Pick<PublicProfileSettingsResponse, "textNumber" | "whatsappNumber" | "settings">, link: Pick<EntryLinkView, "externalUrl"> | null, channel: TextChannel = "sms"): string | null {
  const number = channel === "whatsapp" ? view.whatsappNumber : view.textNumber;
  if (!number || link?.externalUrl) return null;
  return phoneDisplay(number, view.settings.address.countryCode ?? "CA");
}

/** Invite texts, or Invite WhatsApp messages: `number` as the sign prints it, `withCode` when the sign is a link's. */
export function InviteTexts({ id, checked, onChange, number, withCode, channel = "sms" }: { id: string; checked: boolean; onChange: (checked: boolean) => void; number: string; withCode: boolean; channel?: TextChannel }) {
  const { t } = useTranslation("settings");
  const words = channel === "whatsapp" ? "qrCode.whatsapp" : "qrCode.text";
  return (
    <Field orientation="horizontal">
      <Checkbox aria-describedby={`${id}-hint`} checked={checked} id={id} onCheckedChange={(next) => onChange(next === true)} />
      <FieldContent>
        <FieldLabel htmlFor={id}>{t(`${words}.label`)}</FieldLabel>
        <FieldDescription id={`${id}-hint`}>{t(`${words}.${withCode ? "hintCode" : "hint"}`, { number })}</FieldDescription>
      </FieldContent>
    </Field>
  );
}
