import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const BARS = 160;

// A waveform of the whole sound; clicking it seeks and plays from there.
export function SoundView({
  src,
  compact = false,
  action,
}: {
  src: string;
  compact?: boolean;
  action?: ReactNode;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    const context = new AudioContext();
    void fetch(src, { signal: request.signal })
      .then((res) => res.arrayBuffer())
      .then((bytes) => context.decodeAudioData(bytes))
      .then((buffer) => !request.signal.aborted && setPeaks(peaksOf(buffer.getChannelData(0))))
      .catch((error) => {
        if (!request.signal.aborted) throw error;
      })
      .finally(() => void context.close());
    return () => request.abort();
  }, [src]);

  useEffect(() => {
    const element = canvas.current;
    const player = audio.current;
    if (!element || !player || !peaks) return;
    const draw = () => {
      element.width = element.clientWidth * devicePixelRatio;
      element.height = element.clientHeight * devicePixelRatio;
      const context = element.getContext("2d");
      if (!context) return;
      const played = player.duration ? player.currentTime / player.duration : 0;
      const width = element.width / BARS;
      // The bars take the canvas's text color, so they follow the theme.
      context.fillStyle = getComputedStyle(element).color;
      peaks.forEach((peak, i) => {
        const height = Math.max(1, peak * element.height);
        context.globalAlpha = i / BARS < played ? 1 : 0.35;
        context.fillRect(i * width, (element.height - height) / 2, width * 0.7, height);
      });
    };
    let frame = requestAnimationFrame(function loop() {
      draw();
      if (playing) frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [peaks, playing, time]);

  return (
    <div className="flex flex-col gap-2">
      <canvas
        ref={canvas}
        className={cn(
          "w-full cursor-pointer rounded-lg bg-muted text-primary",
          compact ? "h-8" : "h-24",
        )}
        onClick={(event) => {
          const player = audio.current;
          if (!player?.duration) return;
          const box = event.currentTarget.getBoundingClientRect();
          player.currentTime = ((event.clientX - box.left) / box.width) * player.duration;
          void player.play();
        }}
      />
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size={compact ? "sm" : "default"}
          onClick={() => (playing ? audio.current?.pause() : void audio.current?.play())}
        >
          {playing ? "Pause" : "Play"}
        </Button>
        {action}
        <span className="text-sm text-muted-foreground tabular-nums">{time.toFixed(1)} s</span>
      </div>
      <audio
        ref={audio}
        src={src}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
      />
    </div>
  );
}

function peaksOf(samples: Float32Array) {
  const size = Math.ceil(samples.length / BARS);
  const peaks = Array.from({ length: BARS }, (_, bar) => {
    let peak = 0;
    for (let i = bar * size; i < Math.min(samples.length, (bar + 1) * size); i++)
      peak = Math.max(peak, Math.abs(samples[i]));
    return peak;
  });
  const loudest = Math.max(...peaks) || 1;
  return peaks.map((peak) => peak / loudest);
}
