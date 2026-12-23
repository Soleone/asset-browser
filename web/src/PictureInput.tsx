import { ImageUp } from "lucide-react";
import type { ReactNode } from "react";
import { uploadedReference } from "@/api";

export type OwnPicture = { src: string; data: string; name: string };

/** Picks a PNG from this computer. */
export function PictureInput({
  children,
  onChoose,
  onError,
}: {
  children: ReactNode;
  onChoose: (picture: OwnPicture) => void;
  onError: (message: string) => void;
}) {
  const choose = (file?: File) => {
    if (!file) return;
    if (file.size > 16 * 1024 * 1024) return onError("Choose a PNG up to 16 MiB.");
    onError("");
    const reader = new FileReader();
    reader.onloadend = () => {
      const src = typeof reader.result === "string" ? reader.result : "";
      try {
        onChoose({ src, data: uploadedReference(src), name: file.name });
      } catch (problem) {
        onError((problem as Error).message);
      }
    };
    reader.readAsDataURL(file);
  };
  return (
    <label className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-sm underline-offset-4 hover:underline has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <ImageUp className="size-4 text-muted-foreground" aria-hidden />
      {children}
      <input
        type="file"
        accept="image/png"
        className="sr-only"
        onChange={(event) => choose(event.target.files?.[0])}
      />
    </label>
  );
}
