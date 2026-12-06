"use client";

// A widget's whole form, as its line in the list opens it: what it is and
// where it runs, how it looks, what the chat offers, and its code.

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { EntryPointReceptionist } from "../receptionists/entry-point-receptionist";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { Textarea } from "../ui/textarea";
import { DEFAULT_COLOR, DEFAULT_POSITION, ownWebsite, suggestedName, withLocale, type WidgetDraft, type WidgetRecord } from "./widget-draft";
import { ChatOptions, ColorField, PositionField, WebsitesField } from "./widget-fields";
import { WidgetInstall } from "./widget-install";
import type { WidgetRowContext } from "./widget-row";

/** Languages the widget's words can be fixed to, with their settings label keys. */
export const WIDGET_LOCALE_OPTIONS = [
  { value: "en", labelKey: "widget.locales.english" },
  { value: "fr", labelKey: "widget.locales.french" },
  { value: "es", labelKey: "widget.locales.spanish" },
  { value: "sr", labelKey: "widget.locales.serbian" },
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-4">
      <h4 className="type-item-title" id={id}>{title}</h4>
      {children}
    </section>
  );
}

export function WidgetEditor({ record, draft, onChange, context }: { record: WidgetRecord; draft: WidgetDraft; onChange: (draft: WidgetDraft) => void; context: WidgetRowContext }) {
  const { t } = useTranslation("settings");
  const { canManage, receptionists, businessName, dashboardOrigin, embedOrigin } = context;
  const disabled = !canManage;
  const base = `widget-${record.id}`;
  const config = draft.config;
  const setConfig = (next: WidgetDraft["config"]) => onChange({ ...draft, config: next });
  const defaultReceptionist = receptionists.find((receptionist) => receptionist.isDefault)?.name ?? "";
  return (
    <div className="flex flex-col gap-10">
      <div className="grid gap-x-12 gap-y-10 lg:grid-cols-2">
        <Section id={`${base}-general`} title={t("widget.sections.general")}>
          <FieldGroup className="gap-6">
            <Field data-disabled={disabled || undefined}>
              <FieldLabel htmlFor={`${base}-name`}>{t("widget.fields.name")}</FieldLabel>
              <Input disabled={disabled} id={`${base}-name`} maxLength={120} onChange={(event) => onChange({ ...draft, name: event.target.value })} placeholder={suggestedName(draft.websites, dashboardOrigin) || t("widget.fields.namePlaceholder")} value={draft.name} />
              <FieldDescription>{t("widget.fields.nameHint")}</FieldDescription>
            </Field>
            <WebsitesField disabled={disabled} id={`${base}-websites`} onChange={(websites) => onChange({ ...draft, websites })} websites={draft.websites} />
            <EntryPointReceptionist
              disabled={disabled}
              hint={t("widget.fields.receptionistHint", { name: defaultReceptionist })}
              label={t("widget.fields.receptionist")}
              onChange={(receptionistId) => onChange({ ...draft, receptionistId })}
              readOnly={disabled}
              receptionists={receptionists}
              value={draft.receptionistId ?? record.receptionistId ?? null}
            />
          </FieldGroup>
        </Section>
        <Section id={`${base}-look`} title={t("widget.sections.look")}>
          <FieldGroup className="gap-6">
            <ColorField disabled={disabled} id={`${base}-color`} onChange={(color) => setConfig({ ...config, color })} value={config.color ?? DEFAULT_COLOR} />
            <PositionField disabled={disabled} onChange={(position) => setConfig({ ...config, position })} value={config.position ?? DEFAULT_POSITION} />
            <Field data-disabled={disabled || undefined}>
              <FieldLabel htmlFor={`${base}-title`}>{t("widget.fields.title")}</FieldLabel>
              <Input disabled={disabled} id={`${base}-title`} maxLength={160} onChange={(event) => setConfig({ ...config, title: event.target.value })} placeholder={businessName} value={config.title ?? ""} />
              <FieldDescription>{businessName ? t("widget.fields.titleHint", { name: businessName }) : t("widget.fields.titleHintAny")}</FieldDescription>
            </Field>
            <Field data-disabled={disabled || undefined}>
              <FieldLabel htmlFor={`${base}-subtitle`}>{t("widget.fields.subtitle")}</FieldLabel>
              <Input disabled={disabled} id={`${base}-subtitle`} maxLength={320} onChange={(event) => setConfig({ ...config, subtitle: event.target.value })} placeholder={t("widget.fields.subtitlePlaceholder")} value={config.subtitle ?? ""} />
            </Field>
            <Field data-disabled={disabled || undefined}>
              <FieldLabel htmlFor={`${base}-greeting`}>{t("widget.fields.greeting")}</FieldLabel>
              <Textarea className="min-h-20" disabled={disabled} id={`${base}-greeting`} maxLength={400} onChange={(event) => setConfig({ ...config, greeting: event.target.value })} placeholder={t("widget.fields.greetingPlaceholder")} value={config.greeting ?? ""} />
            </Field>
            <Field data-disabled={disabled || undefined}>
              <FieldLabel htmlFor={`${base}-language`}>{t("widget.fields.localeOverride")}</FieldLabel>
              <NativeSelect className="w-full sm:max-w-64" disabled={disabled} id={`${base}-language`} onChange={(event) => setConfig(withLocale(config, event.target.value))} value={config.localeOverride ?? ""}>
                <NativeSelectOption value="">{t("widget.locales.visitor")}</NativeSelectOption>
                {WIDGET_LOCALE_OPTIONS.map((option) => <NativeSelectOption key={option.value} value={option.value}>{t(option.labelKey)}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
            <p className="text-sm text-muted-foreground">{t("widget.actions.appearanceHint")}</p>
          </FieldGroup>
        </Section>
      </div>
      <Section id={`${base}-options`} title={t("widget.sections.options")}>
        <ChatOptions config={config} disabled={disabled} idPrefix={base} onChange={setConfig} />
      </Section>
      <Section id={`${base}-install`} title={t("widget.sections.install")}>
        <WidgetInstall embedOrigin={embedOrigin} website={ownWebsite(record.allowedOrigins, dashboardOrigin) || undefined} widgetKey={record.key} />
      </Section>
    </div>
  );
}
