// Phone cameras produce large photos (often 10–25 MB, sometimes HEIC on iPhone). Photos are
// shrunk on the device before upload, so the input limit can be generous.
export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
const IMAGE_EXT = /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/i;

export function validateImageFile(file: File): string | null {
  if (file.size === 0) return "The camera didn't return a photo. Please take it again.";
  // Some phone cameras hand back a photo with no type or file extension: let the decoder decide.
  const isImage = file.type.startsWith("image/") || !file.type || IMAGE_EXT.test(file.name);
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

/** Reads the pixel size from a JPEG/PNG/WebP header without decoding the photo. */
async function headerSize(file: Blob): Promise<{ w: number; h: number } | null> {
  try {
    const b = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    const v = new DataView(b.buffer);
    if (b[0] === 0x89 && b[1] === 0x50) return { w: v.getUint32(16), h: v.getUint32(20) }; // PNG
    const tag = (o: number) => String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!);
    if (tag(0) === "RIFF" && tag(8) === "WEBP") { // WebP
      if (tag(12) === "VP8X") return { w: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)), h: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)) };
      if (tag(12) === "VP8 ") return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff };
      return null;
    }
    if (b[0] !== 0xff || b[1] !== 0xd8) return null; // not JPEG
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1]!;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: v.getUint16(i + 5), w: v.getUint16(i + 7) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + v.getUint16(i + 2);
    }
  } catch { /* unknown format */ }
  return null;
}

/** True for a normal photo the face engine can open itself, without a converted copy (saves time and memory). */
export async function canAnalyseDirectly(file: Blob, maxSide: number) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return false;
  const size = await headerSize(file);
  return !!size && size.w > 0 && size.h > 0 && Math.max(size.w, size.h) <= maxSide * 1.05;
}

async function decodeAny(file: Blob, maxSide: number): Promise<Decoded> {
  if (file.size === 0) throw new Error("The camera didn't return a photo. Please take it again.");
  const size = await headerSize(file);
  const big = size && Math.max(size.w, size.h) > maxSide * 1.5;
  const attempts = [
    // Decode straight to a smaller size: a 48–200 MP phone photo needs 200 MB–800 MB of memory at
    // full size, which low-memory phones refuse ("image could not be decoded").
    ...(big ? [() => decodeWithBitmap(file, { imageOrientation: "from-image", resizeWidth: Math.round(size.w * (maxSide / Math.max(size.w, size.h))), resizeQuality: "high" as const })] : []),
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
export async function prepareImage(file: Blob, maxSide = 2000, quality = 0.9) {
  const img = await decodeAny(file, maxSide);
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
      canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not process the photo — the phone may be low on memory. Close other apps and try again."))), "image/jpeg", quality),
    );
    canvas.width = canvas.height = 0;
    return { blob, width: w, height: h };
  } finally {
    img.release();
  }
}
