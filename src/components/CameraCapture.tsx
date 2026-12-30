// In-page camera. Opening the phone's own camera app (an <input capture>) sends the browser to
// the background, and Android often closes the tab to free memory — the page then reloads and
// the photo is lost. Taking the picture inside the page avoids that entirely.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, RefreshCw, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";

type Props = {
  open: boolean;
  onClose: () => void;
  onCapture: (file: File) => void;
  /** Called when the camera can't be used in the page (no permission, no camera, old browser). */
  onUnavailable: (reason: string) => void;
  /** Which camera to start with. */
  initialFacing?: "environment" | "user";
  /** Short tip shown above the viewfinder. */
  hint?: string;
};

type Range = { max?: number } | undefined;
type ImageCaptureLike = {
  takePhoto: (settings?: { imageWidth?: number; imageHeight?: number }) => Promise<Blob>;
  getPhotoCapabilities?: () => Promise<{ imageWidth?: Range; imageHeight?: Range }>;
};
declare global { interface Window { ImageCapture?: new (track: MediaStreamTrack) => ImageCaptureLike } }

export function CameraCapture({ open, onClose, onCapture, onUnavailable, initialFacing = "environment", hint = "Fit every row of students in the frame" }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [facing, setFacing] = useState<"environment" | "user">(initialFacing);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(false);
  // The photo just taken, shown for review before it is used.
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  useEffect(() => { if (!open) setShot(null); }, [open]);
  // Keep the latest callback without restarting the camera when the parent re-renders.
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setReady(false);
  }, []);

  useEffect(() => {
    if (!open || shot) return;
    let cancelled = false;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) return unavailableRef.current("This browser can't open the camera inside the page.");
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: facing }, width: { ideal: 3840 }, height: { ideal: 2160 } },
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          // Only allow the shutter once real frames arrive (some phones start with a black stream).
          await new Promise<void>((res) => { if (v.readyState >= 2 && v.videoWidth) res(); else { v.onloadeddata = () => res(); setTimeout(res, 4000); } });
          await v.play().catch(() => {});
        }
        if (cancelled) return;
        setReady(true);
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        unavailableRef.current(name === "NotAllowedError"
          ? "Camera permission was blocked. Allow camera access for this site in the browser settings, or use Upload photo."
          : "The camera couldn't be started here.");
      }
    })();
    return () => { cancelled = true; stop(); };
  }, [open, facing, stop, shot]);

  // Back button / Escape closes the camera.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  async function shoot() {
    const v = videoRef.current;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!v || !track || busy) return;
    setBusy(true);
    setFlash(true);
    setTimeout(() => setFlash(false), 150);
    try {
      let blob: Blob | null = null;
      // Full-resolution still from the camera when the browser supports it (Chrome on Android).
      // On some Android phones takePhoto() never resolves or returns an empty photo, so give it a
      // few seconds and fall back to a frame from the live preview.
      if (window.ImageCapture) {
        const timeout = new Promise<null>((r) => setTimeout(() => r(null), 8000));
        const shoot = async () => {
          const ic = new window.ImageCapture!(track);
          // Ask for a large still (more pixels per distant face), but not the 50-200 MP some
          // phones offer: those need more memory than the browser has, and it closes the page.
          try {
            const caps = await ic.getPhotoCapabilities?.();
            const w = caps?.imageWidth?.max, h = caps?.imageHeight?.max;
            const k = w && h ? Math.min(1, 4096 / Math.max(w, h)) : 0;
            if (w && h) return await ic.takePhoto({ imageWidth: Math.round(w * k), imageHeight: Math.round(h * k) });
          } catch { /* fall through to the default size */ }
          return ic.takePhoto();
        };
        try { blob = await Promise.race([shoot(), timeout]); } catch { blob = null; }
        if (blob && blob.size === 0) blob = null;
      }
      if (!blob) {
        if (!v.videoWidth || !v.videoHeight) throw new Error("camera not ready");
        const c = document.createElement("canvas");
        c.width = v.videoWidth;
        c.height = v.videoHeight;
        c.getContext("2d")!.drawImage(v, 0, 0);
        blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
        c.width = c.height = 0;
      }
      if (!blob || blob.size === 0) throw new Error("capture failed");
      stop();
      const file = new File([blob], `class-${Date.now()}.jpg`, { type: blob.type || "image/jpeg" });
      setShot({ file, url: URL.createObjectURL(file) });
    } catch {
      onUnavailable("The photo couldn't be taken. Try again, or use Upload photo.");
    } finally {
      setBusy(false);
    }
  }

  if (!open || typeof document === "undefined") return null;
  // Rendered at the top of the page (not inside a pop-up form, which would clip it), and
  // clickable even while a pop-up has made the rest of the page inert.
  const layer = "fixed inset-0 z-[100] flex flex-col bg-black text-white";
  if (shot) return createPortal(
    <div data-camera className={layer} style={{ pointerEvents: "auto" }} role="dialog" aria-label="Review photo">
      <div className="flex items-center justify-center p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <p className="text-sm text-white/80">Can you see every student's face?</p>
      </div>
      <div className="relative min-h-0 flex-1"><img src={shot.url} alt="Photo just taken" className="h-full w-full object-contain" /></div>
      <div className="grid grid-cols-2 gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <Button variant="outline" className="h-12 border-white/30 bg-transparent text-base text-white hover:bg-white/10 hover:text-white" onClick={() => setShot(null)}>
          <RotateCcw className="mr-2 h-5 w-5" />Retake
        </Button>
        <Button className="h-12 text-base" onClick={() => onCapture(shot.file)}><Check className="mr-2 h-5 w-5" />Use photo</Button>
      </div>
    </div>,
    document.body,
  );
  return createPortal(
    <div data-camera className={layer} style={{ pointerEvents: "auto" }} role="dialog" aria-label="Camera">
      <div className="flex items-center justify-between p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 hover:text-white" aria-label="Close camera" onClick={onClose}><X className="h-6 w-6" /></Button>
        <p className="text-center text-sm text-white/80">{hint}</p>
        <Button variant="ghost" size="icon" className="text-white hover:bg-white/10 hover:text-white" aria-label="Switch camera"
          onClick={() => { stop(); setFacing((f) => (f === "environment" ? "user" : "environment")); }}><RefreshCw className="h-5 w-5" /></Button>
      </div>
      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted autoPlay className="h-full w-full object-contain" />
        {/* Rule-of-thirds guide */}
        <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
          {Array.from({ length: 9 }).map((_, i) => <div key={i} className="border border-white/10" />)}
        </div>
        {!ready && <div className="absolute inset-0 grid place-items-center"><Loader2 className="h-8 w-8 animate-spin text-white/70" /></div>}
        {flash && <div className="absolute inset-0 bg-white/70" />}
      </div>
      <div className="flex items-center justify-center p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <button type="button" aria-label="Take photo" disabled={!ready || busy} onClick={shoot}
          className="grid h-[72px] w-[72px] place-items-center rounded-full border-4 border-white/90 transition active:scale-95 disabled:opacity-40">
          <span className="block h-14 w-14 rounded-full bg-white" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
