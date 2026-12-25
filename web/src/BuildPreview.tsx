import { LoaderCircle } from "lucide-react";
import { Suspense, lazy } from "react";
import clips from "@/creature-previews/clips.json";

const TakeView = lazy(() => import("@/viewers/TakeView"));
const files = import.meta.glob<string>("./creature-previews/*.glb", {
  eager: true,
  query: "?url",
  import: "default",
});

/** A grey creature of this build, moving the way a new one will. scripts/creature-preview.mjs makes them. */
export function BuildPreview({ build }: { build: string }) {
  return (
    <div className="relative grid aspect-video w-full max-w-md place-items-center overflow-hidden rounded-lg bg-muted">
      <Suspense fallback={<LoaderCircle className="motion-safe:animate-spin" />}>
        <TakeView
          key={build}
          url={files[`./creature-previews/${build}.glb`]}
          clips={clips[build as keyof typeof clips]}
        />
      </Suspense>
    </div>
  );
}
