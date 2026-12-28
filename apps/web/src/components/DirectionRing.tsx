"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { anchorElement } from "@/lib/anchors";
import { directionTrack, type DirectionTrack } from "@/lib/table3d/directionTrack";
import { resolveRadius, tableBox } from "@/lib/table3d/outline";
import { FLAT_VIEW, createView } from "@/lib/table3d/projection";
import { useTable3dActive } from "@/lib/table3d/registry";

interface DirectionRingProps {
  direction: 1 | -1;
  /** Selects the parts of the table that lie over the track. */
  covers: string;
  /** Changes when other elements match `covers`. */
  coversKey: string;
  /** The seats stand around the table, so the arrows go between them. */
  seated?: boolean;
}

interface Drawing extends DirectionTrack {
  width: number;
  height: number;
}

/** The dashed line along the rim, with arrows that point to the next player. */
export function DirectionRing({ direction, covers, coversKey, seated = false }: DirectionRingProps) {
  const ref = useRef<SVGSVGElement>(null);
  const table3d = useTable3dActive();
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [shown, setShown] = useState({ direction, turned: false });
  if (shown.direction !== direction) setShown({ direction, turned: true });

  useEffect(() => {
    const svg = ref.current;
    const rim = anchorElement("table");
    const table = svg?.closest(".round-table");
    if (!svg || !rim || !table) return;
    const layer = table3d ? document.querySelector<HTMLElement>(".table3d-layer") : null;
    const covering = [...table.querySelectorAll<HTMLElement>(covers)];

    const measure = () => {
      const { width, height } = svg.getBoundingClientRect();
      const outer = rim.getBoundingClientRect();
      if (width < 40 || height < 40) return;
      // The same lens as the scene, with its optical centre on the table.
      const view = layer ? createView(layer.clientWidth, layer.clientHeight, 0, 0) : FLAT_VIEW;
      const box = tableBox(view, outer.width, outer.height,
        resolveRadius(getComputedStyle(rim).borderTopLeftRadius, outer.width, outer.height));
      const centerX = outer.left + outer.width / 2;
      const centerY = outer.top + outer.height / 2;
      const track = directionTrack(view, box, covering.map((element) => {
        // The layout size, because an active seat may be in the middle of a scale animation.
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2 - centerX;
        const y = rect.top + rect.height / 2 - centerY;
        return {
          left: x - element.offsetWidth / 2, right: x + element.offsetWidth / 2,
          top: y - element.offsetHeight / 2, bottom: y + element.offsetHeight / 2
        };
      }), seated);
      setDrawing((old) => (old?.dashes === track.dashes && old.width === width && old.height === height ? old : { ...track, width, height }));
    };

    const observer = new ResizeObserver(measure);
    for (const element of [rim, layer, ...covering]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [covers, coversKey, seated, table3d]);

  return (
    <svg ref={ref} className="direction-ring" viewBox={drawing ? `${-drawing.width / 2} ${-drawing.height / 2} ${drawing.width} ${drawing.height}` : undefined} aria-hidden="true">
      {drawing ? (
        <>
          <path className="direction-dashes" d={drawing.dashes} />
          {drawing.arrows.map((arrow, index) => (
            <g
              key={`${index}:${direction}`}
              className={`direction-arrow ${shown.turned ? "is-turning" : ""}`}
              transform={`translate(${arrow.x} ${arrow.y}) rotate(${direction === 1 ? arrow.heading : arrow.heading + 180}) scale(${drawing.arrowScale})`}
              style={{ "--place": direction === 1 ? index : drawing.arrows.length - 1 - index } as CSSProperties}
            >
              <path d="M-6 -5.5L-1 0L-6 5.5M1 -5.5L6 0L1 5.5" />
            </g>
          ))}
        </>
      ) : null}
    </svg>
  );
}
