/** A picture the user gave, as the PNG the server takes. */
export type AttachedPicture = { src: string; data: string; name: string };

const pngUrl = "data:image/png;base64,";
// Keeps a converted photo within the 16 MiB the server takes.
const longestSide = 2048;

const dataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Could not read that picture."));
    reader.readAsDataURL(file);
  });

async function convertedToPng(file: File) {
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("Choose a readable PNG, JPG or WebP picture.");
  });
  const scale = Math.min(1, longestSide / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

/** A PNG keeps its bytes. Anything else the browser can read becomes one. */
export async function readPicture(file: File): Promise<AttachedPicture> {
  if (file.size > 16 * 1024 * 1024) throw new Error("Choose a picture up to 16 MiB.");
  const src = file.type === "image/png" ? await dataUrl(file) : await convertedToPng(file);
  if (!src.startsWith(`${pngUrl}iVBORw0KGgo`)) throw new Error("Choose a readable PNG.");
  return { src, data: src.slice(pngUrl.length), name: file.name };
}
