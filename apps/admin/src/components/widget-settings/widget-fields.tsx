"use client";

// The pieces of a widget's form that the list and the New widget dialog
// share: its status badge, its websites as chips, its color, its position on
// the page, and its chat options as switches.

import { X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ButtonGroup } from "../ui/button-group";
import { Checkbox } from "../ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel, FieldTitle } from "../ui/field";
import { Input } from "../ui/input";
import { Surface } from "../ui/surface";
import { Switch } from "../ui/switch";
import { addWebsites, hexColor, leadFormOn, PRESET_COLORS, sixDigitColor, withLeadForm, withLeadFormChoice, type WidgetConfig, type WidgetPosition, type WidgetStatus } from "./widget-draft";

const statusDots: Record<WidgetStatus, string> = { active: "bg-emerald-500", disabled: "bg-amber-500", revoked: "bg-muted-foreground/40" };

export function StatusBadge({ status }: { status: WidgetStatus }) {
  const { t } = useTranslation("settings");
  return (
    <Badge className={cn("font-normal", status === "revoked" && "text-muted-foreground")} variant="outline">
      <span aria-hidden="true" className={cn("size-1.5 rounded-full", statusDots[status])} />
      {t(`widget.status.${status}`)}
    </Badge>
  );
}

export function ColorDot({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-3 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/20", className)} style={{ background: color }} />;
}

/** A website as its chip shows it: the host for https, the whole address otherwise, since http and www are other websites. */
function chipText(origin: string): string {
  return origin.replace(/^https:\/\//i, "");
}

/**
 * The websites a widget may run on, as chips. Typing an address and pressing
 * Enter, typing a comma or a space, pasting a list or leaving the box adds
 * each website; what isn't a website address stays in the box, explained.
 */
export function WebsitesField({ id, websites, onChange, disabled = false, error }: { id: string; websites: string[]; onChange: (websites: string[]) => void; disabled?: boolean; error?: string | null }) {
  const { t } = useTranslation("settings");
  const [text, setText] = useState("");
  const [invalid, setInvalid] = useState<string[]>([]);
  const add = (value: string) => {
    const result = addWebsites(websites, value);
    if (result.websites.length !== websites.length) onChange(result.websites);
    setInvalid(result.invalid);
    setText(result.invalid.join(" "));
  };
  const message = invalid.length ? t("widget.fields.websitesInvalid", { website: invalid.join(" ") }) : error ?? null;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <Field data-disabled={disabled || undefined} data-invalid={message ? true : undefined}>
      <FieldLabel htmlFor={id}>{t("widget.fields.websites")}</FieldLabel>
      <div className="flex min-h-9 w-full flex-wrap items-center gap-1.5 rounded-xl border border-input bg-input/30 px-1.5 py-1 transition-colors focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 has-aria-invalid:border-destructive">
        {websites.map((website) => (
          <span className="inline-flex min-w-0 max-w-full items-center gap-0.5 rounded-full bg-muted py-0.5 ps-2.5 pe-1 text-sm" dir="ltr" key={website}>
            <span className="truncate">{chipText(website)}</span>
            {disabled ? null : (
              <button aria-label={t("widget.fields.removeWebsite", { website: chipText(website) })} className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50" onClick={() => onChange(websites.filter((item) => item !== website))} type="button">
                <X aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </span>
        ))}
        <input
          aria-describedby={message ? `${hintId} ${errorId}` : hintId}
          aria-invalid={message ? true : undefined}
          autoCapitalize="none"
          autoComplete="off"
          className="h-7 min-w-36 flex-1 bg-transparent px-1.5 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
          dir="ltr"
          disabled={disabled}
          id={id}
          inputMode="url"
          onBlur={() => { if (text.trim()) add(text); }}
          onChange={(event) => {
            const value = event.target.value;
            // A comma, a space or a pasted list ends each website.
            if (/[\s,;]/.test(value)) add(value);
            else {
              setText(value);
              if (invalid.length) setInvalid([]);
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Enter adds the website instead of sending the form it sits in.
            event.preventDefault();
            if (text.trim()) add(text);
          }}
          placeholder={disabled ? undefined : t(websites.length ? "widget.fields.websitesAddMore" : "widget.fields.websitesPlaceholder")}
          spellCheck={false}
          value={text}
        />
      </div>
      <FieldDescription id={hintId}>{t("widget.fields.websitesHint")}</FieldDescription>
      {message ? <FieldError id={errorId}>{message}</FieldError> : null}
    </Field>
  );
}

/**
 * The accent color: the swatch opens the browser's color picker, the box
 * takes a hex code, and the dots are ready-made colors. A half-typed code
 * stays in the box until it's a whole color.
 */
export function ColorField({ id, value, onChange, disabled = false }: { id: string; value: string; onChange: (color: string) => void; disabled?: boolean }) {
  const { t } = useTranslation("settings");
  const [typed, setTyped] = useState({ base: value, text: value });
  const text = typed.base === value ? typed.text : value;
  const pick = (color: string) => { if (color !== value) onChange(color); };
  return (
    <Field data-disabled={disabled || undefined}>
      <FieldLabel htmlFor={id}>{t("widget.fields.color")}</FieldLabel>
      <div className="flex flex-wrap items-center gap-3">
        <label className={cn("relative size-9 shrink-0 rounded-full ring-1 ring-black/10 has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 dark:ring-white/20", disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer")} style={{ background: value }}>
          <input aria-label={t("widget.fields.colorPicker")} className="absolute inset-0 size-full cursor-[inherit] opacity-0" disabled={disabled} onChange={(event) => pick(event.target.value)} type="color" value={sixDigitColor(value)} />
        </label>
        <Input
          autoComplete="off"
          className="w-28 font-mono"
          dir="ltr"
          disabled={disabled}
          id={id}
          maxLength={7}
          onBlur={() => setTyped({ base: value, text: value })}
          onChange={(event) => {
            setTyped({ base: value, text: event.target.value });
            const color = hexColor(event.target.value);
            if (color) pick(color);
          }}
          spellCheck={false}
          value={text}
        />
        <div className="flex flex-wrap items-center gap-2">
          {PRESET_COLORS.map((preset) => (
            <button
              aria-label={t("widget.fields.colorPreset", { color: preset })}
              aria-pressed={preset === value}
              className={cn("size-6 rounded-full ring-1 ring-black/10 outline-none transition-shadow focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:ring-white/20", preset === value && "ring-2 ring-foreground ring-offset-2 ring-offset-background dark:ring-foreground")}
              disabled={disabled}
              key={preset}
              onClick={() => pick(preset)}
              style={{ background: preset }}
              type="button"
            />
          ))}
        </div>
      </div>
    </Field>
  );
}

const POSITIONS: Array<{ value: WidgetPosition; key: string }> = [
  { value: "bottom-left", key: "widget.positions.left" },
  { value: "bottom-center", key: "widget.positions.center" },
  { value: "bottom-right", key: "widget.positions.right" },
];

/** Where the chat bubble or the Talk button sits along the bottom of the page. */
export function PositionField({ value, onChange, disabled = false }: { value: WidgetPosition; onChange: (position: WidgetPosition) => void; disabled?: boolean }) {
  const { t } = useTranslation("settings");
  const titleId = useId();
  return (
    <Field data-disabled={disabled || undefined}>
      <FieldTitle id={titleId}>{t("widget.fields.position")}</FieldTitle>
      <div>
        <ButtonGroup aria-labelledby={titleId}>
          {POSITIONS.map((position) => (
            <Button aria-pressed={position.value === value} disabled={disabled} key={position.value} onClick={() => { if (position.value !== value) onChange(position.value); }} size="sm" type="button" variant={position.value === value ? "default" : "outline"}>
              {t(position.key)}
            </Button>
          ))}
        </ButtonGroup>
      </div>
    </Field>
  );
}

function OptionRow({ id, title, hint, checked, onCheckedChange, disabled, children }: { id: string; title: string; hint: string; checked: boolean; onCheckedChange: (checked: boolean) => void; disabled: boolean; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <label className="text-sm font-medium" htmlFor={id}>{title}</label>
          <p className="text-sm text-muted-foreground">{hint}</p>
        </div>
        <Switch aria-label={title} checked={checked} className="mt-0.5" disabled={disabled} id={id} onCheckedChange={(next) => onCheckedChange(next)} />
      </div>
      {children}
    </div>
  );
}

const LEAD_CHOICES = ["showBeforeChat", "requireEmail", "requirePhone"] as const;

/** The lead form and live chat with the team, each a switch, the lead form's choices under it while it's on. */
export function ChatOptions({ idPrefix, config, onChange, disabled = false }: { idPrefix: string; config: WidgetConfig; onChange: (config: WidgetConfig) => void; disabled?: boolean }) {
  const { t } = useTranslation("settings");
  const leadForm = leadFormOn(config);
  return (
    <Surface className="flex flex-col divide-y divide-border">
      <OptionRow checked={leadForm} disabled={disabled} hint={t("widget.fields.leadFormHint")} id={`${idPrefix}-lead-form`} onCheckedChange={(on) => onChange(withLeadForm(config, on))} title={t("widget.fields.leadForm")}>
        {leadForm ? (
          <div className="flex flex-col gap-3">
            {LEAD_CHOICES.map((choice) => (
              <div className="flex items-center gap-2.5" key={choice}>
                <Checkbox checked={Boolean(config.leadForm?.[choice])} disabled={disabled} id={`${idPrefix}-${choice}`} onCheckedChange={(checked) => onChange(withLeadFormChoice(config, choice, checked))} />
                <label className="text-sm" htmlFor={`${idPrefix}-${choice}`}>{t(`widget.fields.${choice}`)}</label>
              </div>
            ))}
          </div>
        ) : null}
      </OptionRow>
      <OptionRow checked={Boolean(config.liveChat?.enabled)} disabled={disabled} hint={t("widget.fields.liveChatHint")} id={`${idPrefix}-live-chat`} onCheckedChange={(on) => onChange({ ...config, liveChat: { enabled: on } })} title={t("widget.fields.liveChat")} />
    </Surface>
  );
}
