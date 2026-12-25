import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const BARS = 160;
const MAX_PEAK_CACHE = 64;
const peakCache = new Map<string, number[]>();
let sharedAudioContext: AudioContext | null = null;

function audioContext() {
  return (sharedAudioContext ??= new AudioContext());
}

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
  const color = useRef("");
  const [loaded, setLoaded] = useState<{ src: string; peaks: number[]; url?: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);

  const peaks = peakCache.get(src) ?? (loaded?.src === src ? loaded.peaks : null);
  const audioSrc = loaded?.src === src && loaded.url ? loaded.url : src;

  useEffect(() => {
    if (peakCache.has(src)) return;
    const request = new AbortController();
    let objectUrl: string | undefined;
    void fetch(src, { signal: request.signal })
      .then((res) => res.blob())
      .then(async (blob) => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        const buffer = await audioContext().decodeAudioData(await blob.arrayBuffer());
        if (request.signal.aborted) return;
        const computed = peaksOf(buffer.getChannelData(0));
        peakCache.delete(src);
        peakCache.set(src, computed);
        if (peakCache.size > MAX_PEAK_CACHE) {
          const oldest = peakCache.keys().next().value;
          if (oldest) peakCache.delete(oldest);
        }
        setLoaded({ src, peaks: computed, url: objectUrl });
      })
      .catch((error) => {
        if (!request.signal.aborted) throw error;
      });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  const draw = useCallback(() => {
    const element = canvas.current;
    const player = audio.current;
    if (!element || !player || !peaks || !element.width || !element.height) return;
    const context = element.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, element.width, element.height);
    const played = player.duration ? player.currentTime / player.duration : 0;
    const width = element.width / BARS;
    // The bars take the canvas's text color, so they follow the theme.
    context.fillStyle = color.current || getComputedStyle(element).color;
    for (let i = 0; i < peaks.length; i++) {
      const height = Math.max(1, peaks[i] * element.height);
      context.globalAlpha = i / BARS < played ? 1 : 0.35;
      context.fillRect(i * width, (element.height - height) / 2, width * 0.7, height);
    }
  }, [peaks]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const syncSize = () => {
      const nextWidth = Math.round(element.clientWidth * devicePixelRatio);
      const nextHeight = Math.round(element.clientHeight * devicePixelRatio);
      if (element.width !== nextWidth) element.width = nextWidth;
      if (element.height !== nextHeight) element.height = nextHeight;
      color.current = getComputedStyle(element).color;
      draw();
    };
    syncSize();
    const observer = new ResizeObserver(syncSize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [draw]);

  useEffect(() => {
    if (!peaks) return;
    let frame = requestAnimationFrame(function loop() {
      draw();
      if (playing) frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  }, [peaks, playing, draw]);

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
          draw();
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
        src={audioSrc}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onSeeked={() => draw()}
        onTimeUpdate={(event) => {
          setTime(event.currentTarget.currentTime);
          if (!playing) draw();
        }}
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
