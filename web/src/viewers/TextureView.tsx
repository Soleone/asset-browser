import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const CHANNELS = ["RGB", "R", "G", "B", "A"] as const;
type Channel = (typeof CHANNELS)[number];
type RawTexture = { data: Uint8ClampedArray; width: number; height: number };

// A 2D canvas multiplies color by alpha, which erases packed masks whose alpha is not opacity, so the pixels are
// read back through WebGL as stored.
async function rawPixels(src: string, signal: AbortSignal): Promise<RawTexture> {
  const bitmap = await createImageBitmap(await (await fetch(src, { signal })).blob(), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
    if (!gl) throw new Error("WebGL2 is not available");
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const data = new Uint8ClampedArray(bitmap.width * bitmap.height * 4);
    gl.readPixels(0, 0, bitmap.width, bitmap.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return { data, width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close();
  }
}

// Click toggles between fit and actual pixels; one channel shows as grayscale; tiling repeats the texture 3 × 3.
export function TextureView({ src }: { src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [raw, setRaw] = useState<RawTexture | null>(null);
  const [channel, setChannel] = useState<Channel>("RGB");
  const [tiled, setTiled] = useState(false);
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    void rawPixels(src, request.signal)
      .then((pixels) => {
        if (!request.signal.aborted) setRaw(pixels);
      })
      .catch((error) => {
        if (!request.signal.aborted) throw error;
      });
    return () => request.abort();
  }, [src]);

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!raw || !context) return;
    const offset = CHANNELS.indexOf(channel) - 1;
    const source = raw.data;
    const out = new Uint8ClampedArray(source.length);
    if (offset < 0) {
      out.set(source);
      for (let i = 3; i < out.length; i += 4) out[i] = 255;
    } else {
      for (let i = 0; i < source.length; i += 4) {
        const value = source[i + offset];
        out[i] = out[i + 1] = out[i + 2] = value;
        out[i + 3] = 255;
      }
    }
    const tile = new ImageData(out, raw.width, raw.height);
    if (!tiled) {
      context.canvas.width = raw.width;
      context.canvas.height = raw.height;
      context.putImageData(tile, 0, 0);
      return;
    }
    const stamp = new OffscreenCanvas(raw.width, raw.height);
    stamp.getContext("2d")?.putImageData(tile, 0, 0);
    context.canvas.width = raw.width * 3;
    context.canvas.height = raw.height * 3;
    const pattern = context.createPattern(stamp, "repeat");
    if (pattern) {
      context.fillStyle = pattern;
      context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    }
  }, [raw, channel, tiled]);
  return (
    <div className="flex flex-col gap-2">
      <div className="aspect-square overflow-auto rounded-lg bg-muted">
        <canvas
          ref={canvas}
          className={actualSize ? "cursor-zoom-out" : "size-full cursor-zoom-in object-contain"}
          onClick={() => setActualSize((a) => !a)}
        />
      </div>
      <div className="flex flex-wrap gap-1">
        {CHANNELS.map((name) => (
          <Button
            key={name}
            size="sm"
            variant={channel === name ? "secondary" : "ghost"}
            onClick={() => setChannel(name)}
          >
            {name}
          </Button>
        ))}
        <Button
          size="sm"
          variant={tiled ? "secondary" : "ghost"}
          onClick={() => setTiled((t) => !t)}
        >
          Tile
        </Button>
      </div>
    </div>
  );
}
