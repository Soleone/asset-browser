import { type ReactElement, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { InlineRadioGroup } from "@/components/variants/radio-group";
import type { FeedbackKind, FeedbackReport } from "@/feedback/worker";

/** The Worker in `web/src/feedback`, which files reports as GitHub issues. */
const FEEDBACK_URL = "https://supplydrop-feedback.login-ccf.workers.dev";

const KINDS: [FeedbackKind, string][] = [
  ["idea", "Feedback"],
  ["bug", "Bug"],
];

export async function sendFeedback(report: FeedbackReport): Promise<string> {
  try {
    const response = await fetch(FEEDBACK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
    });
    const body = (await response.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!response.ok || !body.url) throw new Error(body.error ?? "The report couldn't be sent.");
    return body.url;
  } catch (caught) {
    // fetch throws a TypeError when it gets no response at all.
    if (caught instanceof TypeError) {
      throw new Error(
        "Supplydrop couldn't reach the internet. Your report is still here; try again.",
      );
    }
    throw caught;
  }
}

/** Mounted only while open, so every opening starts a fresh report. */
export function FeedbackDialog({
  source,
  onClose,
  initial,
}: {
  source: string;
  onClose: () => void;
  /** A report started for the person, like a crash. */
  initial?: { title: string; description: string };
}): ReactElement {
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issueUrl, setIssueUrl] = useState<string | null>(null);

  async function submit(): Promise<void> {
    setSending(true);
    setError(null);
    try {
      setIssueUrl(await sendFeedback({ kind, title, description, source }));
    } catch (caught) {
      setError((caught as Error).message);
    } finally {
      setSending(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AnchoredDialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send feedback</DialogTitle>
          <DialogDescription>
            Reports become public issues on GitHub, so leave out anything private.
          </DialogDescription>
        </DialogHeader>
        {issueUrl ? (
          <>
            <p role="status" className="text-sm">
              Thanks, it's in. You can follow it at{" "}
              <span className="wrap-anywhere select-text">{issueUrl}</span>
            </p>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <InlineRadioGroup
              aria-label="Kind of report"
              value={kind}
              onValueChange={(value) => setKind(value as FeedbackKind)}
            >
              {KINDS.map(([value, label]) => (
                <Field key={value} orientation="horizontal" className="w-auto">
                  <RadioGroupItem value={value} id={`feedback-${value}`} />
                  <FieldLabel htmlFor={`feedback-${value}`}>{label}</FieldLabel>
                </Field>
              ))}
            </InlineRadioGroup>
            <Field>
              <FieldLabel htmlFor="feedback-title">Title</FieldLabel>
              <Input
                id="feedback-title"
                required
                maxLength={200}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="feedback-description">Description</FieldLabel>
              <Textarea
                id="feedback-description"
                required
                maxLength={10_000}
                className="max-h-64 min-h-24"
                placeholder={
                  kind === "bug"
                    ? "What happened, and what did you expect?"
                    : "What's on your mind?"
                }
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            <p className="text-xs text-muted-foreground">Sent with: {source}</p>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={sending || !title.trim() || !description.trim()}>
                {sending ? "Sending…" : "Send"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </AnchoredDialogContent>
    </Dialog>
  );
}
