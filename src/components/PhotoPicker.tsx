// "Take photo" + "Choose from gallery". A plain file input on new Android phones opens only the
// photo picker (no camera), so the camera gets its own button with `capture`.
import { useRef } from "react";
import { Camera, ImageUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Props = {
  onFiles: (files: File[]) => void;
  multiple?: boolean;
  disabled?: boolean | undefined;
  /** "user" = front camera (selfie of the student), "environment" = back camera. */
  facing?: "user" | "environment";
  className?: string;
};

export function PhotoPicker({ onFiles, multiple = false, disabled, facing = "environment", className }: Props) {
  const cam = useRef<HTMLInputElement>(null);
  const gal = useRef<HTMLInputElement>(null);
  const take = (list: FileList | null) => { if (list?.length) onFiles(Array.from(list)); };
  return (
    <div className={cn("grid grid-cols-2 gap-2", className)}>
      <Button type="button" variant="outline" className="h-11" disabled={disabled} onClick={() => cam.current?.click()}>
        <Camera className="mr-2 h-4 w-4" />Take photo
      </Button>
      <Button type="button" variant="outline" className="h-11" disabled={disabled} onClick={() => gal.current?.click()}>
        <ImageUp className="mr-2 h-4 w-4" /><span className="sm:hidden">Gallery</span><span className="hidden sm:inline">Choose file{multiple ? "s" : ""}</span>
      </Button>
      <input ref={cam} type="file" accept="image/*" capture={facing} hidden onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
      <input ref={gal} type="file" accept="image/*,.heic,.heif" multiple={multiple} hidden onChange={(e) => { take(e.target.files); e.target.value = ""; }} />
    </div>
  );
}
