"use client";

// One widget in the list: a line with its color, name, status, website and
// last use, which opens its whole form in place. Its changes live here, so
// they survive closing the line; Save sends them, Cancel drops them.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { Check, Pause, Play, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { intlLocale } from "@/lib/locale";
import { requestJson } from "@/lib/request-json";
import { ConfirmActionDialog } from "../confirm-action-dialog";
import type { ReceptionistOption } from "../receptionists/receptionist-choices";
import { entryPointErrorMessage, isEntryPointError } from "../receptionists/receptionist-errors";
import { AccordionContent, AccordionItem, AccordionTrigger } from "../ui/accordion";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DEFAULT_COLOR, draftChanged, draftFromRecord, mainWebsite, sameWidget, savedRecord, savePayload, websiteName, type WidgetDraft, type WidgetRecord, type WidgetSave, type WidgetStatus } from "./widget-draft";
import { WidgetEditor } from "./widget-editor";
import { ColorDot, StatusBadge } from "./widget-fields";

export type WidgetRowContext = {
  businessId: string;
  businessName: string;
  receptionists: ReceptionistOption[];
  /** Owners and admins change widgets; everyone else sees them and copies their code. */
  canManage: boolean;
  /** Where the code loads the widget from: the dashboard's own address. */
  embedOrigin: string;
  /** The deployment's address, which a new widget lists first and a name never comes from. */
  dashboardOrigin: string;
  locale: string;
};

/** What the server said when it refused, in the dashboard's language where it can. */
export function widgetErrorMessage(error: Error, t: TFunction<"settings">): string {
  if (isEntryPointError(error)) return entryPointErrorMessage(error, t);
  if ((error as { code?: unknown }).code === "not_found") return t("receptionists:entry.errors.gone");
  return error.message;
}

export function WidgetRow({ record, context }: { record: WidgetRecord; context: WidgetRowContext }) {
  const { t } = useTranslation("settings");
  const queryClient = useQueryClient();
  const { businessId, receptionists, canManage, dashboardOrigin } = context;
  // The widget as last saved, which the form's changes are measured against.
  const [saved, setSaved] = useState(record);
  const [draft, setDraft] = useState<WidgetDraft>(() => draftFromRecord(record));
  const [justSaved, setJustSaved] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const answering = saved.receptionistId ?? receptionists.find((receptionist) => receptionist.isDefault)?.id ?? null;
  const dirty = draftChanged(draft, saved, answering);
  // A newer copy from the server replaces the form, unless the owner has changes in it.
  if (record !== saved && !dirty) {
    setSaved(record);
    if (!sameWidget(record, saved)) setDraft(draftFromRecord(record));
  }

  // A reload or a closed tab would lose what isn't saved, so the browser asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const url = `/api/widget-keys?businessId=${encodeURIComponent(businessId)}&id=${encodeURIComponent(record.id)}`;
  const save = useMutation({
    mutationFn: async (payload: WidgetSave) => await requestJson<{ ok: true; record?: Partial<WidgetRecord> }>(url, { method: "PATCH", body: JSON.stringify(payload) }),
    meta: { inlineError: true },
  });
  const status = useMutation({
    mutationFn: async (next: WidgetStatus) => await requestJson(url, { method: "PATCH", body: JSON.stringify({ status: next }) }),
    onSuccess: async () => await queryClient.invalidateQueries({ queryKey: ["widget-keys", businessId] }),
    meta: { inlineError: true },
  });

  const update = (next: WidgetDraft) => {
    setDraft(next);
    setJustSaved(false);
  };
  const submit = () => {
    const sent = savePayload(draft, answering, dashboardOrigin);
    const from = draft;
    status.reset();
    save.mutate(sent, {
      onSuccess: (result) => {
        const next = savedRecord(saved, sent, result.record);
        setSaved(next);
        // Changes typed while it saved stay in the form.
        setDraft((current) => (current === from ? draftFromRecord(next) : current));
        setJustSaved(true);
        void queryClient.invalidateQueries({ queryKey: ["widget-keys", businessId] });
      },
    });
  };
  const cancel = () => {
    setSaved(record);
    setDraft(draftFromRecord(record));
    save.reset();
  };
  const name = record.label || t("widget.list.untitled");
  const error = save.error ?? status.error;
  const actions = {
    dirty,
    justSaved,
    saving: save.isPending,
    statusPending: status.isPending,
    status: record.status,
    error: error ? widgetErrorMessage(error, t) : null,
    onSave: submit,
    onCancel: cancel,
    onStatus: (next: WidgetStatus) => { save.reset(); status.mutate(next); },
    onRevoke: () => { status.reset(); setRevokeOpen(true); },
  };

  return (
    <AccordionItem data-widget-id={record.id} value={record.id}>
      <AccordionTrigger className="min-w-0 gap-3 px-4 sm:px-5">
        <WidgetSummary dashboardOrigin={dashboardOrigin} dirty={dirty} locale={context.locale} name={name} record={record} />
      </AccordionTrigger>
      <AccordionContent className="px-4 sm:px-5">
        {record.status === "revoked" ? (
          <p className="text-sm text-muted-foreground">{t("widget.actions.revokedNote")}</p>
        ) : (
          <div className="flex flex-col gap-8 pt-1">
            {canManage ? <WidgetActions {...actions} announce /> : null}
            {record.status === "disabled" ? <p className="-mt-4 text-sm text-amber-700 dark:text-amber-400">{t("widget.actions.pausedNote")}</p> : null}
            <WidgetEditor context={context} draft={draft} onChange={update} record={saved} />
            {canManage ? <WidgetActions {...actions} /> : null}
          </div>
        )}
      </AccordionContent>
      <ConfirmActionDialog
        cancelLabel={t("widget.actions.keep")}
        confirmLabel={t("widget.actions.revokeConfirm")}
        confirmVariant="destructive"
        description={t("widget.actions.revokeDescription")}
        details={status.error ? <p className="text-sm text-destructive" role="alert">{widgetErrorMessage(status.error, t)}</p> : null}
        onConfirm={async () => {
          await status.mutateAsync("revoked");
          toast.success(t("widget.actions.revokedToast", { name }));
        }}
        onOpenChange={setRevokeOpen}
        open={revokeOpen}
        pending={status.isPending}
        title={t("widget.actions.revokeTitle", { name })}
      />
    </AccordionItem>
  );
}

/** The folded line: what the widget is, whether it's on, where it runs and when it last ran. */
function WidgetSummary({ record, name, dirty, locale, dashboardOrigin }: { record: WidgetRecord; name: string; dirty: boolean; locale: string; dashboardOrigin: string }) {
  const { t } = useTranslation("settings");
  const website = mainWebsite(record.allowedOrigins, dashboardOrigin);
  const more = record.allowedOrigins.length - 1;
  const lastUsed = record.lastUsedAt
    ? t("widget.list.lastUsed", { date: new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium" }).format(new Date(record.lastUsedAt)) })
    : t("widget.list.neverUsed");
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-4">
      <span className="flex min-w-0 items-center gap-2.5">
        <ColorDot color={record.config.color ?? DEFAULT_COLOR} />
        <span className="truncate">{name}</span>
        <StatusBadge status={record.status} />
        {dirty ? <Badge className="font-normal" variant="secondary">{t("widget.list.unsaved")}</Badge> : null}
      </span>
      <span className="flex min-w-0 items-center gap-3 ps-5.5 text-sm font-normal text-muted-foreground sm:ms-auto sm:ps-0">
        {website ? (
          <span className="flex min-w-0 items-center gap-1" dir="ltr">
            <span className="truncate">{websiteName(website)}</span>
            {more > 0 ? <span className="shrink-0">{t("widget.list.moreWebsites", { count: more })}</span> : null}
          </span>
        ) : null}
        <span className="shrink-0 whitespace-nowrap">{lastUsed}</span>
      </span>
    </span>
  );
}

type WidgetActionsProps = {
  dirty: boolean;
  justSaved: boolean;
  saving: boolean;
  statusPending: boolean;
  status: WidgetStatus;
  error: string | null;
  onSave: () => void;
  onCancel: () => void;
  onStatus: (status: WidgetStatus) => void;
  onRevoke: () => void;
  /** Only one of the two rows announces a refusal, so it's read out once. */
  announce?: boolean;
};

/**
 * Save, Cancel, Pause or Resume, and Revoke, at the top of the form and again
 * at its end, from this one component so the two rows can't differ. They sit
 * at the left, clear of the toasts in the bottom right corner.
 */
function WidgetActions({ dirty, justSaved, saving, statusPending, status, error, onSave, onCancel, onStatus, onRevoke, announce = false }: WidgetActionsProps) {
  const { t } = useTranslation("settings");
  const busy = saving || statusPending;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={!dirty || busy} loading={saving} onClick={onSave} size="sm" type="button">{t("widget.actions.save")}</Button>
        <Button disabled={!dirty || busy} onClick={onCancel} size="sm" type="button" variant="ghost">{t("widget.actions.cancel")}</Button>
        <span className="text-sm text-muted-foreground">
          {dirty ? t("widget.list.unsaved") : justSaved ? <span className="inline-flex items-center gap-1"><Check aria-hidden="true" className="size-3.5" />{t("widget.actions.saved")}</span> : null}
        </span>
        <span aria-hidden="true" className="mx-1 hidden h-5 w-px bg-border sm:block" />
        {status === "active" ? <Button disabled={busy} loading={statusPending} onClick={() => onStatus("disabled")} size="sm" type="button" variant="outline"><Pause data-icon="inline-start" />{t("widget.actions.pause")}</Button> : null}
        {status === "disabled" ? <Button disabled={busy} loading={statusPending} onClick={() => onStatus("active")} size="sm" type="button" variant="outline"><Play data-icon="inline-start" />{t("widget.actions.resume")}</Button> : null}
        <Button disabled={busy} onClick={onRevoke} size="sm" type="button" variant="ghost"><Trash2 data-icon="inline-start" />{t("widget.actions.revoke")}</Button>
      </div>
      {error ? <p className="text-sm text-destructive" role={announce ? "alert" : undefined}>{error}</p> : null}
    </div>
  );
}
