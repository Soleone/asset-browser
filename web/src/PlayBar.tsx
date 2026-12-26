import { Pause, Play } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";
import { Tip } from "@/Tip";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import type { Playback } from "@/viewers/ModelView";

const SPEEDS = [1, 0.5, 0.25];

/** Pauses, slows down and scrubs the clip a viewer plays. */
export function PlayBar({
  playback,
  paused,
  onPaused,
}: {
  playback: RefObject<Playback>;
  paused: boolean;
  onPaused: (paused: boolean) => void;
}) {
  const [speed, setSpeed] = useState(1);
  const [{ time, duration }, setAt] = useState({ time: 0, duration: 0 });
  useEffect(() => {
    playback.current.speed = paused ? 0 : speed;
  }, [playback, paused, speed]);
  useEffect(() => {
    let frame = requestAnimationFrame(function follow() {
      const { time, duration } = playback.current;
      setAt((at) => (at.time === time && at.duration === duration ? at : { time, duration }));
      frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [playback]);
  return (
    <div className="flex items-center gap-2">
      <Tip label={paused ? "Play (Space)" : "Pause (Space)"}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={paused ? "Play" : "Pause"}
          onClick={() => onPaused(!paused)}
        >
          {paused ? <Play /> : <Pause />}
        </Button>
      </Tip>
      <Slider
        aria-label="Moment"
        className="flex-1"
        max={duration || 1}
        step={0.01}
        value={[Math.min(time, duration)]}
        onValueChange={(next) => {
          onPaused(true);
          playback.current.seek = [next].flat()[0];
        }}
      />
      <Tip label="Speed">
        <Button
          variant="ghost"
          size="sm"
          className="w-14"
          aria-label={`Speed ${speed}×`}
          onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
        >
          <span className="tabular-nums">{speed}×</span>
        </Button>
      </Tip>
    </div>
  );
}
