"use client";

// New widget: a short form (name, websites, who answers, and optionally
// another widget's look to start from), then the new widget's code to copy.
// Its look and chat options are changed afterwards in its line of the list.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useId, useState, type ComponentProps, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { requestJson } from "@/lib/request-json";
import { EntryPointReceptionist } from "../receptionists/entry-point-receptionist";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { newWidgetConfig, ownWebsite, suggestedName, websiteName, type WidgetConfig, type WidgetRecord } from "./widget-draft";
import { WebsitesField } from "./widget-fields";
import { WidgetInstall } from "./widget-install";
import { widgetErrorMessage, type WidgetRowContext } from "./widget-row";

type CreateBody = { label?: string; allowedOrigins: string[]; config: WidgetConfig; receptionistId?: string };
type Created = { id: string; key: string; websites: string[] };

type NewWidgetDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Changes each time the dialog opens, so it starts empty again. */
  run: number;
  /** The business's widgets, whose look a new one may copy. */
  widgets: WidgetRecord[];
  context: WidgetRowContext;
  /** The websites a new widget starts with: the deployment's own address, when it has one. */
  defaultWebsites: string[];
  /** Opens the new widget's line in the list, to change its look and options. */
  onCustomize: (id: string) => void;
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
};

export function NewWidgetDialog({ open, onOpenChange, run, widgets, context, defaultWebsites, onCustomize, finalFocus }: NewWidgetDialogProps) {
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg" finalFocus={finalFocus}>
        <NewWidgetSteps context={context} defaultWebsites={defaultWebsites} key={run} onClose={() => onOpenChange(false)} onCustomize={onCustomize} widgets={widgets} />
      </DialogContent>
    </Dialog>
  );
}

function NewWidgetSteps({ widgets, context, defaultWebsites, onClose, onCustomize }: { widgets: WidgetRecord[]; context: WidgetRowContext; defaultWebsites: string[]; onClose: () => void; onCustomize: (id: string) => void }) {
  const { t } = useTranslation("settings");
  const queryClient = useQueryClient();
  const id = useId();
  const { businessId, receptionists, dashboardOrigin } = context;
  const [name, setName] = useState("");
  const [websites, setWebsites] = useState(defaultWebsites);
  // Null, or the default receptionist, leaves the new widget with whoever is the default.
  const [receptionistId, setReceptionistId] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const defaultReceptionist = receptionists.find((receptionist) => receptionist.isDefault);
  const sources = widgets.filter((widget) => widget.status !== "revoked");
  const create = useMutation({
    mutationFn: async (body: CreateBody) => {
      const result = await requestJson<{ key: { id: string; key: string } }>(`/api/widget-keys?businessId=${encodeURIComponent(businessId)}`, { method: "POST", body: JSON.stringify(body) });
      // The list has the new widget before its code shows, so "Change look and options" finds its line.
      await queryClient.invalidateQueries({ queryKey: ["widget-keys", businessId] });
      return result;
    },
    meta: { inlineError: true },
  });

  if (created) return <NewWidgetReady context={context} created={created} onClose={onClose} onCustomize={onCustomize} />;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (create.isPending || !websites.length) return;
    const label = name.trim() || suggestedName(websites, dashboardOrigin);
    const body: CreateBody = {
      ...(label ? { label } : {}),
      allowedOrigins: websites,
      config: newWidgetConfig(sources.find((widget) => widget.id === sourceId)),
      ...(receptionistId && receptionistId !== defaultReceptionist?.id ? { receptionistId } : {}),
    };
    create.mutate(body, { onSuccess: (result) => setCreated({ id: result.key.id, key: result.key.key, websites }) });
  };

  return (
    <form className="flex min-w-0 flex-col gap-6" noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{t("widget.create.title")}</DialogTitle>
        <DialogDescription>{t("widget.create.description")}</DialogDescription>
      </DialogHeader>
      <FieldGroup className="gap-6">
        <Field>
          <FieldLabel htmlFor={`${id}-name`}>{t("widget.fields.name")}</FieldLabel>
          <Input id={`${id}-name`} maxLength={120} onChange={(event) => setName(event.target.value)} placeholder={suggestedName(websites, dashboardOrigin) || t("widget.fields.namePlaceholder")} value={name} />
          <FieldDescription>{t("widget.fields.nameHint")}</FieldDescription>
        </Field>
        <WebsitesField error={submitted && !websites.length ? t("widget.fields.websitesEmpty") : null} id={`${id}-websites`} onChange={setWebsites} websites={websites} />
        <EntryPointReceptionist
          hint={t("widget.fields.receptionistHint", { name: defaultReceptionist?.name ?? "" })}
          label={t("widget.fields.receptionist")}
          onChange={setReceptionistId}
          receptionists={receptionists}
          value={receptionistId}
        />
        {sources.length ? (
          <Field>
            <FieldLabel htmlFor={`${id}-source`}>{t("widget.create.startFrom")}</FieldLabel>
            <NativeSelect className="w-full" id={`${id}-source`} onChange={(event) => setSourceId(event.target.value)} value={sourceId}>
              <NativeSelectOption value="">{t("widget.create.startFromDefault")}</NativeSelectOption>
              {sources.map((widget) => <NativeSelectOption key={widget.id} value={widget.id}>{t("widget.create.startFromCopy", { name: widget.label || t("widget.list.untitled") })}</NativeSelectOption>)}
            </NativeSelect>
            <FieldDescription>{t("widget.create.startFromHint")}</FieldDescription>
          </Field>
        ) : null}
      </FieldGroup>
      {create.error ? <p className="text-sm text-destructive" role="alert">{widgetErrorMessage(create.error, t)}</p> : null}
      <DialogFooter>
        <Button onClick={onClose} type="button" variant="outline">{t("widget.create.cancel")}</Button>
        <Button loading={create.isPending} type="submit">{t("widget.create.action")}</Button>
      </DialogFooter>
    </form>
  );
}

/** The dialog's second step: the new widget's code, and a way on to its look and options. */
function NewWidgetReady({ created, context, onClose, onCustomize }: { created: Created; context: WidgetRowContext; onClose: () => void; onCustomize: (id: string) => void }) {
  const { t } = useTranslation("settings");
  const website = ownWebsite(created.websites, context.dashboardOrigin);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <span aria-hidden="true" className="flex size-6 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"><Check className="size-4" /></span>
          {t("widget.created.title")}
        </DialogTitle>
        <DialogDescription>{website ? t("widget.created.description", { website: websiteName(website) }) : t("widget.created.descriptionAny")}</DialogDescription>
      </DialogHeader>
      <WidgetInstall embedOrigin={context.embedOrigin} website={website || undefined} widgetKey={created.key} />
      <DialogFooter className="sm:justify-between">
        <Button onClick={() => onCustomize(created.id)} type="button" variant="outline">{t("widget.created.customize")}</Button>
        <Button onClick={onClose} type="button">{t("widget.created.done")}</Button>
      </DialogFooter>
    </div>
  );
}
