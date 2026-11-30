import type { SVGProps } from "react";

/**
 * Panel disclosure icons.
 *
 * Every collapse/expand affordance in Aethryn uses these instead of a generic arrow.
 * They are drawn rather than imported so the geometry can be tuned for the product:
 *
 *  - a **sharp miter tip** (the direction you are about to travel) with **soft round
 *    tails** — reads as a solid chevron rather than a hairline stroke;
 *  - generous optical centring inside the 24×24 box, so the glyph does not drift when
 *    it is rotated;
 *  - a matched pair: `Chevron` for a single step, `Chevrons` for "reveal the rest",
 *    so the two never get confused.
 */

export type PanelDir = "left" | "right" | "up" | "down";

/* ------------------------------------------------------------------ */
/*  Panel handle icons                                                 */
/* ------------------------------------------------------------------ */

/**
 * The panel handle glyph.
 *
 * A rounded rectangle stands for the panel; a solid bar marks the edge that will remain
 * after the panel is folded away. The bar sits on the **left** when the panel is about to
 * collapse towards the left and on the **right** when it is about to expand towards the
 * right – the same affordance an editor uses for "toggle sidebar", but drawn here so the
 * outline and the bar share one geometry at every size.
 *
 * The proportions follow the reference: the panel is a little wider than tall and the bar
 * is inset from the outline with a clean gap.
 */
const FRAME = { x: 3.2, y: 6.4, w: 17.6, h: 11.2, rx: 2.4 };
const BAR = { w: 3.2, h: 6.2, rx: 1.3 };

/**
 * Which edge the solid bar belongs on.
 *
 * A left-hand panel collapses towards the left and expands towards the right; a right-hand
 * panel is the mirror image. Top and bottom panels use the vertical equivalent.
 */
export function panelBarSide(side: "left" | "right" | "top" | "bottom", open: boolean): "left" | "right" | "top" | "bottom" {
  switch (side) {
    case "left":
      return open ? "left" : "right";
    case "right":
      return open ? "right" : "left";
    case "top":
      return open ? "top" : "bottom";
    default:
      return open ? "bottom" : "top";
  }
}

export type PanelIconProps = SVGProps<SVGSVGElement> & {
  /** Where the panel lives. */
  side: "left" | "right" | "top" | "bottom";
  /** Whether the panel is currently open. */
  open: boolean;
  size?: number;
  /** Weight of the outline. */
  strokeWidth?: number;
};

/**
 * The collapse/expand handle for a panel.
 *
 * The icon shows the *result* of pressing the button: a solid bar on the edge the panel
 * will fold towards.
 */
export function PanelIcon({ side, open, size = 16, strokeWidth = 1.85, ...rest }: PanelIconProps) {
  const bar = panelBarSide(side, open);
  const gap = 2.7;
  const inset = 2.45;

  const barRect =
    bar === "left"
      ? { x: FRAME.x + inset, y: FRAME.y + (FRAME.h - BAR.h) / 2, width: BAR.w, height: BAR.h, rx: BAR.rx }
      : bar === "right"
        ? { x: FRAME.x + FRAME.w - inset - BAR.w, y: FRAME.y + (FRAME.h - BAR.h) / 2, width: BAR.w, height: BAR.h, rx: BAR.rx }
        : bar === "top"
          ? { x: FRAME.x + (FRAME.w - BAR.w) / 2, y: FRAME.y + inset, width: BAR.w, height: BAR.h, rx: BAR.rx }
          : { x: FRAME.x + (FRAME.w - BAR.w) / 2, y: FRAME.y + FRAME.h - inset - BAR.h, width: BAR.w, height: BAR.h, rx: BAR.rx };

  void gap;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <rect x={FRAME.x} y={FRAME.y} width={FRAME.w} height={FRAME.h} rx={FRAME.rx} />
      <rect x={barRect.x} y={barRect.y} width={barRect.width} height={barRect.height} rx={barRect.rx} fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Single chevron – one step in `dir`. */
const SINGLE: Record<PanelDir, string> = {
  right: "M9.6 5.4 L15.2 12 L9.6 18.6",
  left: "M14.4 5.4 L8.8 12 L14.4 18.6",
  up: "M5.4 14.4 L12 8.8 L18.6 14.4",
  down: "M18.6 9.6 L12 15.2 L5.4 9.6",
};

/** Double chevron – "there is more to reveal". */
const DOUBLE: Record<PanelDir, [string, string]> = {
  right: ["M6.6 6.6 L10.6 12 L6.6 17.4", "M13.4 6.6 L17.4 12 L13.4 17.4"],
  left: ["M17.4 6.6 L13.4 12 L17.4 17.4", "M10.6 6.6 L6.6 12 L10.6 17.4"],
  up: ["M6.6 17.4 L12 13.4 L17.4 17.4", "M6.6 10.6 L12 6.6 L17.4 10.6"],
  down: ["M17.4 6.6 L12 10.6 L6.6 6.6", "M17.4 13.4 L12 17.4 L6.6 13.4"],
};

type IconProps = SVGProps<SVGSVGElement> & {
  dir?: PanelDir;
  size?: number;
  /** Stroke weight. The default reads as a solid glyph at small sizes. */
  strokeWidth?: number;
};

/**
 * A single, bold disclosure chevron.
 *
 * `dir` is the direction the chevron points. Use it to show where the panel will go
 * when the control is pressed.
 */
export function Chevron({ dir = "right", size = 16, strokeWidth = 3.1, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d={SINGLE[dir]} />
    </svg>
  );
}

/**
 * A double disclosure chevron – used on in-panel sections that reveal more content
 * ("Advanced", tool details, agent activity).
 */
export function Chevrons({ dir = "right", size = 15, strokeWidth = 2.5, ...rest }: IconProps) {
  const [a, b] = DOUBLE[dir];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="miter"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      <path d={a} />
      <path d={b} />
    </svg>
  );
}

/**
 * The chevron a panel handle should show.
 *
 * `side` is where the panel lives, `open` is its current state: a panel on the left
 * collapses to the right, a panel on the right collapses to the left, and a bottom
 * panel collapses upwards.
 */
export function panelChevronDir(side: "left" | "right" | "top" | "bottom", open: boolean): PanelDir {
  switch (side) {
    case "left":
      return open ? "left" : "right";
    case "right":
      return open ? "right" : "left";
    case "bottom":
      return open ? "down" : "up";
    default:
      return open ? "up" : "down";
  }
}

/**
 * Disclosure control for a section that reveals more content.
 *
 * The glyph changes direction instead of spinning: it points right while the section
 * is closed and down once it is open. That is the classic disclosure pattern and it
 * stays unambiguous at every size.
 */
export function Disclosure({
  open,
  size = 15,
  double = true,
  strokeWidth,
  className,
}: {
  open: boolean;
  size?: number;
  /** Double chevron by default; a single one for compact rows. */
  double?: boolean;
  strokeWidth?: number;
  className?: string;
}) {
  const dir: PanelDir = open ? "down" : "right";
  return double ? (
    <Chevrons dir={dir} size={size} strokeWidth={strokeWidth ?? 2.6} className={className} />
  ) : (
    <Chevron dir={dir} size={size} strokeWidth={strokeWidth ?? 3} className={className} />
  );
}

/**
 * Disclosure control for a dropdown that lists options (a select, not a section).
 */
export function SelectChevron({ open, size = 15, className }: { open: boolean; size?: number; className?: string }) {
  return <Chevron dir={open ? "up" : "down"} size={size} strokeWidth={2.8} className={className} />;
}
