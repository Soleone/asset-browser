import { Clapperboard } from "lucide-react";
import { Select, SelectItem, SelectValue } from "@/components/ui/select";
import { AnchoredSelectContent, OverlaySelectTrigger } from "@/components/variants/select";

/** Which of a model's own animations plays. */
export function ClipSelect({
  clips,
  value,
  onChange,
}: {
  clips: string[];
  value: string;
  onChange: (clip: string) => void;
}) {
  return (
    <Select
      items={clips.map((clip) => ({ value: clip, label: clip }))}
      value={value}
      onValueChange={(clip) => clip && onChange(clip)}
    >
      <OverlaySelectTrigger size="sm" className="absolute bottom-2 left-2" aria-label="Animation">
        <Clapperboard />
        <SelectValue />
      </OverlaySelectTrigger>
      <AnchoredSelectContent>
        {clips.map((clip) => (
          <SelectItem key={clip} value={clip}>
            {clip}
          </SelectItem>
        ))}
      </AnchoredSelectContent>
    </Select>
  );
}
