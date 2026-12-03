import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const CHANNELS = ["RGB", "R", "G", "B", "A"] as const;
type Channel = (typeof CHANNELS)[number];

// A 2D canvas multiplies color by alpha, which erases packed masks whose alpha is not opacity, so the pixels are
// read back through WebGL as stored.
async function rawPixels(src: string) {
  const bitmap = await createImageBitmap(await (await fetch(src)).blob(), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
  if (!gl) throw new Error("WebGL2 is not available");
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    gl.getParameter(gl.TEXTURE_BINDING_2D),
    0,
  );
  const data = new Uint8ClampedArray(bitmap.width * bitmap.height * 4);
  gl.readPixels(0, 0, bitmap.width, bitmap.height, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return new ImageData(data, bitmap.width, bitmap.height);
}

// Click toggles between fit and actual pixels; one channel shows as grayscale; tiling repeats the texture 3 × 3.
export function TextureView({ src }: { src: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [channel, setChannel] = useState<Channel>("RGB");
  const [tiled, setTiled] = useState(false);
  const [actualSize, setActualSize] = useState(false);
  useEffect(() => {
    let current = true;
    void rawPixels(src).then((pixels) => {
      const context = canvas.current?.getContext("2d");
      if (!current || !context) return;
      const offset = CHANNELS.indexOf(channel) - 1;
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        if (offset >= 0) data[i] = data[i + 1] = data[i + 2] = data[i + offset];
        data[i + 3] = 255;
      }
      const repeat = tiled ? 3 : 1;
      context.canvas.width = pixels.width * repeat;
      context.canvas.height = pixels.height * repeat;
      for (let x = 0; x < repeat; x++)
        for (let y = 0; y < repeat; y++)
          context.putImageData(pixels, x * pixels.width, y * pixels.height);
    });
    return () => {
      current = false;
    };
  }, [src, channel, tiled]);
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
