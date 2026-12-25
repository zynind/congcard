"use client";

import type { ReactNode } from "react";
import { LazyMotion } from "framer-motion";
import motionFeatures from "@/lib/motionFeatures";

/**
 * `m` components carry no features of their own; strict refuses the full `motion`, which would bring drag and layout
 * projection back. Rooms start with elements that fade in, so the features must be there from the first render.
 */
export function RoomMotion({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={motionFeatures} strict>
      {children}
    </LazyMotion>
  );
}
