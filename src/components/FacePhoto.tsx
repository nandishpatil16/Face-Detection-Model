// Class photo with numbered face boxes and name labels that never overlap.
// Each box carries a number; its label and the "People in this photo" list use the same number.
import { useEffect, useMemo, useRef, useState } from "react";
import { layoutLabels } from "@/lib/label-layout";
import { cn } from "@/lib/utils";
import type { ResolvedFace } from "@/lib/matching";

type Info = { name: string; roll: string; usn: string };
type Props = {
  src: string;
  faces: ResolvedFace[];
  people: Record<string, Info>;
  showLabels: boolean;
  selected: number | null;
  disabled: boolean;
  onSelect: (i: number) => void;
};

let ctx: CanvasRenderingContext2D | null = null;
function textWidth(t: string, font: string) {
  if (typeof document === "undefined") return t.length * 6.5;
  ctx ??= document.createElement("canvas").getContext("2d");
  if (!ctx) return t.length * 6.5;
  ctx.font = font;
  return ctx.measureText(t).width;
}

export function labelFor(f: ResolvedFace, people: Record<string, Info>, short = false) {
  if (!f.student_id) return "Unknown";
  const p = people[f.student_id];
  if (!p) return "Student";
  // Small screens: first name only — full name, roll and USN are in the list under the photo.
  const name = short ? p.name.split(/\s+/)[0]! : p.name;
  return `${name}${!short && p.roll ? ` · ${p.roll}` : ""}${f.state === "uncertain" ? " ?" : ""}`;
}

export function FacePhoto({ src, faces, people, showLabels, selected, disabled, onSelect }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const small = size.w < 520;
  const fontPx = small ? 10 : 11;
  const family = typeof document !== "undefined" ? getComputedStyle(document.body).fontFamily : "sans-serif";
  const font = `600 ${fontPx}px ${family}`;
  const labels = useMemo(() => faces.map((f, i) => `${i + 1} ${labelFor(f, people, small)}`), [faces, people, small]);
  const placed = useMemo(() => {
    if (!size.w) return [];
    const boxes = faces.map((f) => ({ x: f.box.x * size.w, y: f.box.y * size.h, w: f.box.w * size.w, h: f.box.h * size.h }));
    const sizes = labels.map((t) => ({ w: Math.min(size.w, Math.ceil(textWidth(t, font) * 1.06) + 12), h: fontPx + 6 }));
    return layoutLabels(boxes, sizes, size.w, size.h);
  }, [faces, labels, size, font, fontPx]);

  return (
    <div ref={wrap} className="relative mx-auto w-fit select-none">
      <img src={src} alt="Classroom" className="block max-h-[75vh] w-auto rounded" onLoad={() => wrap.current && setSize({ w: wrap.current.clientWidth, h: wrap.current.clientHeight })} />
      {faces.map((f, i) => {
        const ok = f.state === "matched" && !!f.student_id;
        return (
          <button key={`b${i}`} type="button" disabled={disabled} onClick={() => onSelect(i)}
            aria-label={`Face ${i + 1}: ${labelFor(f, people)}`}
            className={cn("absolute rounded-sm border-2 transition-shadow", ok ? "border-success" : "border-warning",
              selected === i && "outline outline-2 outline-offset-2 outline-ring", disabled && "cursor-default")}
            style={{ left: `${f.box.x * 100}%`, top: `${f.box.y * 100}%`, width: `${f.box.w * 100}%`, height: `${f.box.h * 100}%` }}>
            {!showLabels && (
              <span className={cn("absolute -left-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-sm px-0.5 text-[10px] font-bold leading-none",
                ok ? "bg-success text-success-foreground" : "bg-warning text-warning-foreground")}>{i + 1}</span>
            )}
          </button>
        );
      })}
      {showLabels && placed.map((p) => {
        const f = faces[p.index]!;
        const ok = f.state === "matched" && !!f.student_id;
        return (
          <button key={`l${p.index}`} type="button" disabled={disabled} onClick={() => onSelect(p.index)} tabIndex={-1} aria-hidden
            className={cn("absolute overflow-hidden text-ellipsis whitespace-nowrap rounded-sm px-[5px] text-left font-semibold shadow-sm",
              ok ? "bg-success text-success-foreground" : "bg-warning text-warning-foreground", selected === p.index && "ring-2 ring-ring", disabled && "cursor-default")}
            style={{ left: p.x, top: p.y, width: p.w, height: p.h, fontSize: fontPx, lineHeight: `${p.h}px` }}>
            {labels[p.index]}
          </button>
        );
      })}
    </div>
  );
}
