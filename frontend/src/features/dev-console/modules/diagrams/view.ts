export interface View { scale: number; x: number; y: number }

export const MIN_SCALE = 0.05
export const MAX_SCALE = 8

export function clampScale(s: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))
}

/** Scale and offset that centre an image inside a box, never above 100%. */
export function fitView(box: { w: number; h: number }, img: { w: number; h: number }): View {
  if (!img.w || !img.h || !box.w || !box.h) return { scale: 1, x: 0, y: 0 }
  const scale = clampScale(Math.min(box.w / img.w, box.h / img.h, 1))
  return { scale, x: (box.w - img.w * scale) / 2, y: (box.h - img.h * scale) / 2 }
}

/** Zoom by `factor`, keeping the point (px, py) of the box fixed on screen. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const scale = clampScale(v.scale * factor)
  const k = scale / v.scale
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
}
