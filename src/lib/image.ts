export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED = ["image/jpeg", "image/png", "image/webp"];

export function validateImageFile(file: File): string | null {
  if (!ALLOWED.includes(file.type)) return "Please choose a JPG, PNG, or WEBP image.";
  if (file.size > MAX_UPLOAD_BYTES) return "Image is larger than 10 MB.";
  return null;
}

/** Downscales an image in the browser and returns a JPEG blob + base64 (no data: prefix). */
export async function prepareImage(file: File, maxSide = 2000) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, w, h);
  const blob: Blob = await new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not process image"))), "image/jpeg", 0.88),
  );
  const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
  return { blob, base64: dataUrl.split(",")[1], width: w, height: h };
}
