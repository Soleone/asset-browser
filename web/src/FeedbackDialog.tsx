import { ImageUp, X } from "lucide-react";
import { type ReactElement, type SyntheticEvent, useState } from "react";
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
import {
  type FeedbackAttachment,
  type FeedbackAttachmentType,
  type FeedbackKind,
  type FeedbackReport,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
} from "@/feedback/worker";
import { IconButton } from "@/Tip";

/** The Worker in `web/src/feedback`, which files reports as GitHub issues. */
const FEEDBACK_URL = "https://supplydrop-feedback.login-ccf.workers.dev";
const ALLOWED_TYPES = new Set<FeedbackAttachmentType>(["image/png", "image/jpeg", "image/webp"]);
const MAX_LONGEST_SIDE = 2048;

type PendingAttachment = FeedbackAttachment & { id: string; src: string };

const KINDS: [FeedbackKind, string][] = [
  ["idea", "Feedback"],
  ["bug", "Bug"],
];

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });
}

function base64ByteLength(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

async function convertToPng(file: File): Promise<string> {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("Attach a readable PNG, JPEG or WebP image.");
  });
  const scale = Math.min(1, MAX_LONGEST_SIDE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

async function readAttachment(file: File): Promise<PendingAttachment> {
  const allowed = ALLOWED_TYPES.has(file.type as FeedbackAttachmentType);
  let type: FeedbackAttachmentType = allowed ? (file.type as FeedbackAttachmentType) : "image/png";
  let src =
    allowed && file.size <= MAX_ATTACHMENT_BYTES ? await dataUrl(file) : await convertToPng(file);
  if (!allowed || file.size > MAX_ATTACHMENT_BYTES) type = "image/png";
  const comma = src.indexOf(",");
  if (comma === -1) throw new Error("Could not read that image.");
  const data = src.slice(comma + 1);
  if (base64ByteLength(data) > MAX_ATTACHMENT_BYTES) {
    throw new Error("Choose an image up to 5 MiB.");
  }
  return {
    id: crypto.randomUUID(),
    src,
    data,
    type,
    name: file.name || "screenshot.png",
  };
}

/** Pulls image files from a paste or drop event, ignoring office-app text copies that also include a screenshot. */
export function pastedImages(data: DataTransfer | null): File[] {
  if (!data || data.types.includes("text/plain")) return [];
  const fromFiles = [...data.files].filter((file) => file.type.startsWith("image/"));
  if (fromFiles.length > 0) return fromFiles;
  return [...data.items]
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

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
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issueUrl, setIssueUrl] = useState<string | null>(null);

  async function addFiles(files: File[]): Promise<void> {
    if (files.length === 0) return;
    setError(null);
    const room = MAX_ATTACHMENTS - attachments.length;
    if (room <= 0) {
      setError(`You can attach up to ${MAX_ATTACHMENTS} images.`);
      return;
    }
    try {
      const added = await Promise.all(files.slice(0, room).map(readAttachment));
      setAttachments((current) => [...current, ...added].slice(0, MAX_ATTACHMENTS));
      if (files.length > room) {
        setError(`Only the first ${MAX_ATTACHMENTS} images were kept.`);
      }
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  function takeImages(event: SyntheticEvent, data: DataTransfer | null): void {
    const files = pastedImages(data);
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(files);
  }

  async function submit(): Promise<void> {
    setSending(true);
    setError(null);
    try {
      const payload: FeedbackReport = {
        kind,
        title,
        description,
        source,
        ...(attachments.length > 0 && {
          attachments: attachments.map(({ data, type, name }) => ({ data, type, name })),
        }),
      };
      setIssueUrl(await sendFeedback(payload));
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
              <a
                href={issueUrl}
                target="_blank"
                rel="noreferrer"
                className="wrap-anywhere underline underline-offset-4"
              >
                {issueUrl}
              </a>
            </p>
            <DialogFooter>
              <Button onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            onPaste={(event) => takeImages(event, event.clipboardData)}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => takeImages(event, event.dataTransfer)}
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
            <div className="flex flex-col gap-2">
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {attachments.map((attachment) => (
                    <div
                      key={attachment.id}
                      className="flex items-center gap-1.5 rounded-lg border bg-muted/40 p-1 pr-1.5"
                    >
                      <img
                        src={attachment.src}
                        alt={attachment.name ?? "Attachment"}
                        className="size-12 rounded-md bg-muted object-cover"
                      />
                      <IconButton
                        type="button"
                        size="icon-xs"
                        label={`Remove ${attachment.name ?? "attachment"}`}
                        onClick={() =>
                          setAttachments((current) =>
                            current.filter((item) => item.id !== attachment.id),
                          )
                        }
                      >
                        <X />
                      </IconButton>
                    </div>
                  ))}
                </div>
              )}
              {attachments.length < MAX_ATTACHMENTS && (
                <label className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
                  <ImageUp className="size-3.5" aria-hidden />
                  Paste, drop or attach a screenshot
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    className="sr-only"
                    onChange={(event) => {
                      const files = [...(event.target.files ?? [])];
                      event.target.value = "";
                      void addFiles(files);
                    }}
                  />
                </label>
              )}
            </div>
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
