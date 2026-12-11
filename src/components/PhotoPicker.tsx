// "Take photo" + "Choose from gallery". The camera opens inside the page (leaving for the phone's
// camera app lets Android close the tab, and the page comes back without the photo). A plain file
// input on new Android phones opens only the gallery, so the two get separate buttons.
import { useCallback, useRef, useState } from "react";
import { Camera, ImageUp } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CameraCapture } from "@/components/CameraCapture";
import { cn } from "@/lib/utils";

type Props = {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  disabled?: boolean | undefined;
  /** "user" = front camera, "environment" = back camera. */
  facing?: "user" | "environment";
  className?: string;
};

export function PhotoPicker({ onFiles, multiple = false, disabled, facing = "environment", className }: Props) {
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const take = (list: FileList | null) => { if (list?.length) onFiles(Array.from(list)); };
  const close = useCallback(() => setOpen(false), []);
  const unavailable = useCallback((reason: string) => {
    setOpen(false);
    toast.info(`${reason} Opening the phone camera instead.`);
    cam.current?.click();
  }, []);
  return (
    <div className={cn("grid grid-cols-2 gap-2", className)}>
      <Button type="button" variant="outline" className="h-11" disabled={disabled} onClick={() => setOpen(true)}>
        <Camera className="mr-2 h-4 w-4" />Take photo
      </Button>
      <Button type="button" variant="outline" className="h-11" disabled={disabled} onClick={() => gal.current?.click()}>
        <ImageUp className="mr-2 h-4 w-4" /><span className="sm:hidden">Gallery</span><span className="hidden sm:inline">Choose file{multiple ? "s" : ""}</span>
      </Button>
      <input ref={cam} type="file" accept="image/*" capture={facing} hidden onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      <input ref={gal} type="file" accept="image/*,.heic,.heif" multiple={multiple} hidden onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      <CameraCapture open={open} onClose={close} onUnavailable={unavailable} initialFacing={facing}
        hint="Only this student, face clearly visible" onCapture={(f) => { setOpen(false); onFiles([f]); }} />
    </div>
  );
}
