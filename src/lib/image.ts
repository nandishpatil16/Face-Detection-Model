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

type Decoded = { source: CanvasImageSource; width: number; height: number; release: () => void };

/** Decodes through an <img> element: the most forgiving decoder on phones (Ultra-HDR / gain-map
 *  JPEGs, very large camera photos), and it applies the EXIF rotation itself. */
function decodeWithImg(file: Blob): Promise<Decoded> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) { URL.revokeObjectURL(url); reject(new Error("empty image")); return; }
      resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("img decode failed")); };
    img.src = url;
  });
}

async function decodeWithBitmap(file: Blob, options?: ImageBitmapOptions): Promise<Decoded> {
  const bmp = await createImageBitmap(file, options);
  return { source: bmp, width: bmp.width, height: bmp.height, release: () => bmp.close() };
}

async function decodeAny(file: Blob): Promise<Decoded> {
  const attempts = [
    () => decodeWithBitmap(file, { imageOrientation: "from-image" }),
    () => decodeWithImg(file),
    () => decodeWithBitmap(file),
  ];
  for (const attempt of attempts) {
    try { return await attempt(); } catch { /* try the next decoder */ }
  }
  const heic = /heic|heif/i.test(file.type) || (file instanceof File && /\.hei[cf]$/i.test(file.name));
  throw new Error(heic
    ? "This HEIC photo can't be opened in this browser. On iPhone set Settings → Camera → Formats → Most Compatible, or upload a JPG."
    : "This photo couldn't be opened. Try taking it again, or upload a JPG/PNG copy.");
}

/** Decodes (respecting phone rotation), downscales and re-encodes a photo as a JPEG blob. */
export async function prepareImage(file: Blob, maxSide = 2000) {
  const img = await decodeAny(file);
  try {
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img.source, 0, 0, w, h);
    const blob: Blob = await new Promise((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not process the photo — the phone may be low on memory. Close other apps and try again."))), "image/jpeg", 0.9),
    );
    canvas.width = canvas.height = 0;
    return { blob, width: w, height: h };
  } finally {
    img.release();
  }
}
