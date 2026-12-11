// Phone cameras produce large photos (often 10–25 MB, sometimes HEIC on iPhone). Photos are
// shrunk on the device before upload, so the input limit can be generous.
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i;

export function validateImageFile(file: File): string | null {
  const isImage = file.type.startsWith("image/") || (!file.type && IMAGE_EXT.test(file.name));
  if (!isImage) return "Please choose a photo (JPG, PNG, WEBP or HEIC).";
  if (file.size > MAX_UPLOAD_BYTES) return "Photo is larger than 40 MB.";
  return null;
}

/** Decodes (respecting phone rotation), downscales and re-encodes a photo as a JPEG blob. */
export async function prepareImage(file: File, maxSide = 2000) {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("This photo format can't be opened in this browser. Take the photo as JPG (on iPhone: Settings → Camera → Formats → Most Compatible).");
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob: Blob = await new Promise((res, rej) =>
    canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not process the photo."))), "image/jpeg", 0.9),
  );
  canvas.width = canvas.height = 0;
  return { blob, width: w, height: h };
}
