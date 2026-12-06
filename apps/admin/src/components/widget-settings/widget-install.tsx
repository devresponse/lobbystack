"use client";

// A widget's code for a website: the chat widget, or the Talk button alone,
// one at a time, with one Copy button and where to paste it.

import { Check, Copy, MessageCircle, Phone } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { widgetEmbedSnippet, widgetTalkSnippet } from "@lobbystack/shared";

import { Button } from "../ui/button";
import { ButtonGroup } from "../ui/button-group";
import { websiteName } from "./widget-draft";

type Mode = "chat" | "talk";

/**
 * `widgetKey` is null for a widget created before keys were kept, whose code
 * can't be shown. `website` names where to paste it, when the widget has one.
 */
export function WidgetInstall({ widgetKey, website, embedOrigin }: { widgetKey: string | null; website?: string | undefined; embedOrigin: string }) {
  const { t } = useTranslation("settings");
  const [mode, setMode] = useState<Mode>("chat");
  const [copied, setCopied] = useState<Mode | null>(null);
  if (!widgetKey) return <p className="text-sm text-muted-foreground">{t("widget.install.noCode")}</p>;
  const snippet = mode === "chat" ? widgetEmbedSnippet(embedOrigin, widgetKey) : widgetTalkSnippet(embedOrigin, widgetKey);
  const copy = () => {
    void navigator.clipboard?.writeText(snippet);
    setCopied(mode);
  };
  return (
    <div className="flex flex-col gap-3">
      <div>
        <ButtonGroup aria-label={t("widget.install.choose")}>
          <Button aria-pressed={mode === "chat"} onClick={() => setMode("chat")} size="sm" type="button" variant={mode === "chat" ? "default" : "outline"}><MessageCircle data-icon="inline-start" />{t("widget.install.chat")}</Button>
          <Button aria-pressed={mode === "talk"} onClick={() => setMode("talk")} size="sm" type="button" variant={mode === "talk" ? "default" : "outline"}><Phone data-icon="inline-start" />{t("widget.install.talk")}</Button>
        </ButtonGroup>
      </div>
      <p className="text-sm text-muted-foreground">{t(mode === "chat" ? "widget.install.chatHint" : "widget.install.talkHint")}</p>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-xl bg-muted p-3 font-mono text-xs" dir="ltr">{snippet}</pre>
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={copy} size="sm" type="button" variant="outline">{copied === mode ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}{t(copied === mode ? "widget.install.copied" : "widget.install.copy")}</Button>
      </div>
      <p className="text-sm text-muted-foreground">{website ? t("widget.install.where", { website: websiteName(website) }) : t("widget.install.whereAny")}</p>
    </div>
  );
}
