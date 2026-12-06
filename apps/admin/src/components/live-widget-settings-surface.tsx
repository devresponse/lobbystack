"use client";

import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useActiveBusiness } from "@/hooks/use-active-business";
import { requestJson } from "@/lib/request-json";
import { LiveNotificationSettingsSurface } from "./live-notification-settings-surface";
import { PageSurface } from "./page-surface";
import { useReceptionistChoices } from "./receptionists/receptionist-choices";
import { SectionBlock } from "./section-block";
import { Accordion } from "./ui/accordion";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Button } from "./ui/button";
import { Surface } from "./ui/surface";
import { NewWidgetDialog } from "./widget-settings/new-widget-dialog";
import type { WidgetRecord } from "./widget-settings/widget-draft";
import { WidgetRow, type WidgetRowContext } from "./widget-settings/widget-row";

/** The roles the widget API lets change widgets. */
const MANAGER_ROLES = ["business_owner", "business_admin"];

/**
 * Settings > Website widget: the business's widgets, each folded to one line
 * that opens its form in place, a New widget dialog that ends with the code
 * to copy, and each person's own alerts for website chats. defaultOrigin is
 * the website a new widget starts with, the deployment's own address
 * (APP_BASE_URL's origin), which the owner can remove; empty leaves none.
 */
export function LiveWidgetSettingsSurface({ defaultOrigin = "" }: { defaultOrigin?: string } = {}) {
  const { i18n, t } = useTranslation("settings");
  const { businesses, business } = useActiveBusiness();
  const businessId = business?.businessId;
  const billing = useQuery({ queryKey: ["billing", businessId], queryFn: () => requestJson<{ widgetIssuanceEnabled?: boolean }>(`/api/billing?businessId=${encodeURIComponent(businessId!)}`), enabled: Boolean(businessId) });
  const keys = useQuery({ queryKey: ["widget-keys", businessId], queryFn: () => requestJson<{ keys: WidgetRecord[] }>(`/api/widget-keys?businessId=${encodeURIComponent(businessId!)}`), enabled: Boolean(businessId) });
  // With several receptionists each widget names who answers its chats.
  const { receptionists } = useReceptionistChoices(businessId);
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [showRevoked, setShowRevoked] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newRun, setNewRun] = useState(0);
  // The widget whose line takes the focus when the New widget dialog closes, after "Change look and options".
  const focusAfterNew = useRef<string | null>(null);

  const widgets = keys.data?.keys ?? [];
  const revoked = widgets.filter((widget) => widget.status === "revoked");
  const shown = showRevoked ? widgets : widgets.filter((widget) => widget.status !== "revoked");
  const canManage = business ? MANAGER_ROLES.includes(business.role) : false;
  const issuanceEnabled = billing.data?.widgetIssuanceEnabled === true;
  const embedOrigin = typeof window !== "undefined" ? window.location.origin : "";
  const context: WidgetRowContext = {
    businessId: businessId ?? "",
    businessName: business?.name ?? "",
    receptionists,
    canManage,
    embedOrigin,
    dashboardOrigin: defaultOrigin || embedOrigin,
    locale: i18n.resolvedLanguage ?? i18n.language,
  };

  const openNew = () => {
    setNewRun((run) => run + 1);
    setNewOpen(true);
  };
  const customize = (id: string) => {
    focusAfterNew.current = id;
    setOpenIds((ids) => (ids.includes(id) ? ids : [id, ...ids]));
    setNewOpen(false);
  };
  const focusNewWidget = () => {
    const id = focusAfterNew.current;
    focusAfterNew.current = null;
    const trigger = id ? document.querySelector<HTMLElement>(`[data-widget-id="${CSS.escape(id)}"] [data-slot="accordion-trigger"]`) : null;
    if (!trigger) return true;
    trigger.scrollIntoView({ block: "start" });
    return trigger;
  };

  const loading = businesses.isLoading || keys.isLoading;
  const failed = businesses.isError || keys.isError;
  return (
    <PageSurface title={t("widget.title")}>
      <div className="flex flex-col gap-12">
        <SectionBlock
          action={canManage && issuanceEnabled ? <Button onClick={openNew}><Plus data-icon="inline-start" />{t("widget.list.new")}</Button> : undefined}
          description={t("widget.list.description")}
          title={t("widget.list.title")}
        >
          {canManage && billing.isSuccess && !issuanceEnabled ? (
            <Alert>
              <AlertTitle>{t("widget.restricted.title")}</AlertTitle>
              <AlertDescription>{t("widget.restricted.description")}</AlertDescription>
            </Alert>
          ) : null}
          {business && !canManage ? <p className="text-sm text-muted-foreground">{t("widget.list.readOnly")}</p> : null}
          {loading ? <Surface className="px-6 py-12 text-center text-sm text-muted-foreground">{t("widget.list.loading")}</Surface> : null}
          {!loading && failed ? <Surface className="px-6 py-12 text-center text-sm text-destructive">{t("widget.list.unavailable")}</Surface> : null}
          {!loading && !failed && !shown.length && (!widgets.length || (canManage && issuanceEnabled)) ? (
            <Surface className="flex flex-col items-center gap-1 px-6 py-12 text-center">
              {widgets.length ? null : <p className="type-empty-title">{t("widget.list.empty")}</p>}
              {canManage && issuanceEnabled ? <p className="type-empty-description">{t("widget.list.emptyHint")}</p> : null}
            </Surface>
          ) : null}
          {!loading && !failed && shown.length ? (
            <Surface>
              <Accordion multiple onValueChange={(value) => setOpenIds(value as string[])} value={openIds}>
                {shown.map((record) => <WidgetRow context={context} key={record.id} record={record} />)}
              </Accordion>
            </Surface>
          ) : null}
          {!loading && !failed && revoked.length ? (
            <Button className="self-start px-0" onClick={() => setShowRevoked((current) => !current)} size="sm" variant="link">
              {showRevoked ? t("widget.list.hideRevoked") : t("widget.list.showRevoked", { count: revoked.length })}
            </Button>
          ) : null}
        </SectionBlock>
        <SectionBlock description={t("widget.alerts.description")} title={t("widget.alerts.title")}>
          <LiveNotificationSettingsSurface widgetOnly />
        </SectionBlock>
      </div>
      {canManage && businessId ? (
        <NewWidgetDialog
          context={context}
          defaultWebsites={defaultOrigin ? [defaultOrigin] : []}
          finalFocus={focusNewWidget}
          onCustomize={customize}
          onOpenChange={setNewOpen}
          open={newOpen}
          run={newRun}
          widgets={widgets}
        />
      ) : null}
    </PageSurface>
  );
}
