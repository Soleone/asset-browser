import { ImageUp } from "lucide-react";
import type { ReactNode } from "react";
import { type AttachedPicture, readPicture } from "@/attached-picture";

/** Picks a PNG, JPG or WebP from this computer. */
export function PictureInput({
  children,
  onChoose,
  onError,
}: {
  children: ReactNode;
  onChoose: (picture: AttachedPicture) => void;
  onError: (message: string) => void;
}) {
  const choose = (file?: File) => {
    if (!file) return;
    onError("");
    readPicture(file).then(onChoose, (problem: Error) => onError(problem.message));
  };
  return (
    <label className="flex w-fit cursor-pointer items-center gap-1.5 rounded-md text-sm underline-offset-4 hover:underline has-focus-visible:ring-3 has-focus-visible:ring-ring/50">
      <ImageUp className="size-4 text-muted-foreground" aria-hidden />
      {children}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        onChange={(event) => choose(event.target.files?.[0])}
      />
    </label>
  );
}
