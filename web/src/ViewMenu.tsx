import { LayoutGrid, List, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { CardSizeSlider } from "@/CardSize";
import { FilterSelect } from "@/FilterSelect";
import { Tip } from "@/Tip";

const PREVIEW_MODES = [
  { value: "thumbnails", label: "Thumbnails" },
  { value: "hover", label: "3D on hover" },
  { value: "live", label: "Live 3D" },
];
const LAYOUTS = [
  { value: "grid", label: "Grid", Icon: LayoutGrid },
  { value: "list", label: "List", Icon: List },
] as const;

/** How results look, set once and rarely changed. */
export function ViewMenu({
  layout,
  previews,
  composites,
  autoplay,
  cardSize,
  onCardSize,
  onLayout,
  onPreviews,
  onComposites,
  onAutoplay,
}: {
  layout: "grid" | "list";
  previews: string;
  composites: boolean;
  autoplay: boolean;
  cardSize: number;
  onCardSize: (size: number) => void;
  onLayout: (layout: "grid" | "list") => void;
  onPreviews: (mode: string) => void;
  onComposites: (on: boolean) => void;
  onAutoplay: (on: boolean) => void;
}) {
  return (
    <Popover>
      <Tip label="View">
        <PopoverTrigger render={<Button variant="ghost" />} aria-label="View">
          <SlidersHorizontal data-icon="inline-start" />
          <span className="max-2xl:hidden">View</span>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end">
        <PopoverTitle className="sr-only">View</PopoverTitle>
        <div className="flex items-center justify-between gap-2">
          Layout
          <ButtonGroup aria-label="Layout">
            {LAYOUTS.map(({ value, label, Icon }) => (
              <Button
                key={value}
                variant={layout === value ? "secondary" : "outline"}
                aria-pressed={layout === value}
                onClick={() => onLayout(value)}
              >
                <Icon data-icon="inline-start" />
                {label}
              </Button>
            ))}
          </ButtonGroup>
        </div>
        {layout === "grid" && (
          <div className="flex items-center justify-between gap-2">
            Card size
            <CardSizeSlider size={cardSize} onChange={onCardSize} />
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          Previews
          <FilterSelect
            label="3D previews"
            items={PREVIEW_MODES}
            value={previews}
            onChange={onPreviews}
          />
        </div>
        <label className="flex items-center gap-2">
          <Checkbox checked={composites} onCheckedChange={onComposites} />
          Cues, blends and montages
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={autoplay} onCheckedChange={onAutoplay} />
          Auto-play sounds
        </label>
      </PopoverContent>
    </Popover>
  );
}
