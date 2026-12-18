// Points and rectangles in CSS pixels, the one unit every chart contract measures in.

/** A point in CSS pixels, from the chart host's top-left corner. */
export type Point = { readonly x: number; readonly y: number };

/** A rectangle in CSS pixels: its top-left corner and its size. */
export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
