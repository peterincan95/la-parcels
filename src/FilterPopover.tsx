import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { CONFIG } from "./config.js";
import type { VariableKey } from "./data";
import { formatValue, fromT, niceValue, parseValue, toT, type Histogram } from "./selection";
import { COPY } from "./strings.js";

interface Props {
  variable: VariableKey;
  histogram: Histogram | null;
  /** null shows every value. */
  range: [number, number] | null;
  onChange: (range: [number, number] | null) => void;
}

const KEY_STEP = 0.01;
/** CSS px around a handle that grab it rather than the band between the handles. */
const HANDLE_GRAB = 12;

/** One handle follows the pointer, or the band carries both, keeping its width. */
type Drag =
  | { kind: "handle"; handle: 0 | 1 }
  | { kind: "band"; startT: number; loT: number; hiT: number };
/** The least distance between the two value boxes, as a share of the track. */
const VALUE_GAP = 0.2;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** A value box under a handle: shows the value, and takes a typed one on Enter or leaving it. */
function ValueInput({
  label,
  value,
  variable,
  left,
  onCommit,
}: {
  label: string;
  value: number;
  variable: VariableKey;
  left: number;
  onCommit: (value: number) => void;
}) {
  const shown = formatValue(variable, value);
  const [text, setText] = useState(shown);
  const [isEditing, setIsEditing] = useState(false);
  useEffect(() => {
    if (!isEditing) setText(shown);
  }, [shown, isEditing]);

  const commit = () => {
    setIsEditing(false);
    const parsed = parseValue(text);
    if (Number.isFinite(parsed)) onCommit(parsed);
    else setText(shown);
  };

  return (
    <input
      className="filter-value"
      style={{ left: `${left * 100}%` }}
      aria-label={label}
      value={text}
      inputMode="decimal"
      spellCheck={false}
      size={6}
      onFocus={(event) => {
        setIsEditing(true);
        event.target.select();
      }}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setText(shown);
          setIsEditing(false);
        }
      }}
    />
  );
}

export function FilterPopover({ variable, histogram, range, onChange }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef<Drag | null>(null);
  if (!histogram) return <div className="filter-popover" />;

  const { min, max, bins, scale } = histogram;
  const span = max > min;
  const [lo, hi] = range ?? [min, max];
  const tOf = (value: number) => (span ? clamp(toT(clamp(value, min, max), scale, min, max), 0, 1) : 0.5);
  const valueAt = (t: number) => niceValue(variable, fromT(clamp(t, 0, 1), scale, min, max));
  const loT = tOf(lo);
  const hiT = tOf(hi);
  // The value boxes keep apart when the handles are close.
  const middle = clamp((loT + hiT) / 2, VALUE_GAP, 1 - VALUE_GAP);
  const apart = hiT - loT < VALUE_GAP;
  const loLeft = apart ? middle - VALUE_GAP / 2 : loT;
  const hiLeft = apart ? middle + VALUE_GAP / 2 : hiT;

  /** Hands a new range up, or null once it covers everything again. */
  const set = (low: number, high: number) => {
    const a = clamp(Math.min(low, high), min, max);
    const b = clamp(Math.max(low, high), min, max);
    onChange(a <= min && b >= max ? null : [a, b]);
  };
  const setHandle = (handle: 0 | 1, value: number) =>
    handle === 0 ? set(Math.min(value, hi), hi) : set(lo, Math.max(value, lo));

  const shareAt = (event: PointerEvent) => {
    const { left, width } = track.current!.getBoundingClientRect();
    return clamp((event.clientX - left) / width, 0, 1);
  };

  /** Whether the pointer is on the band between the handles, clear of both handles. */
  const isOnBand = (event: PointerEvent) => {
    if (!range) return false;   // a band covering everything has nowhere to move
    const t = shareAt(event);
    const grab = HANDLE_GRAB / track.current!.getBoundingClientRect().width;
    return t > loT + grab && t < hiT - grab;
  };

  /** A value at a share of the track, exact at the ends. */
  const endAware = (t: number) => (t <= 0 ? min : t >= 1 ? max : valueAt(t));

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !span) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const t = shareAt(event);
    if (isOnBand(event)) {
      dragging.current = { kind: "band", startT: t, loT, hiT };
      event.currentTarget.classList.add("dragging-band");
      return;
    }
    // The nearer handle follows the pointer; between two handles at one spot, the one that can move.
    const handle = Math.abs(t - loT) < Math.abs(t - hiT) || (loT === hiT && t < loT) ? 0 : 1;
    dragging.current = { kind: "handle", handle };
    setHandle(handle, valueAt(t));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragging.current;
    if (!drag) {
      event.currentTarget.classList.toggle("over-band", isOnBand(event));
      return;
    }
    if (drag.kind === "handle") {
      setHandle(drag.handle, valueAt(shareAt(event)));
      return;
    }
    const shift = clamp(shareAt(event) - drag.startT, -drag.loT, 1 - drag.hiT);
    set(endAware(drag.loT + shift), endAware(drag.hiT + shift));
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = null;
    event.currentTarget.classList.remove("dragging-band");
  };

  const onHandleKey = (handle: 0 | 1) => (event: KeyboardEvent) => {
    const t = handle === 0 ? loT : hiT;
    const moves: Record<string, number> = {
      ArrowLeft: t - KEY_STEP,
      ArrowDown: t - KEY_STEP,
      ArrowRight: t + KEY_STEP,
      ArrowUp: t + KEY_STEP,
      PageDown: t - KEY_STEP * 10,
      PageUp: t + KEY_STEP * 10,
      Home: 0,
      End: 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const value = next <= 0 ? min : next >= 1 ? max : valueAt(next);
    setHandle(handle, value);
  };

  const height = (count: number) => (CONFIG.histogramHeight === "sqrt" ? Math.sqrt(count) : count);
  const tallest = Math.max(...bins.map(height), 1);

  const handle = (which: 0 | 1, t: number, value: number) => (
    <div
      className="filter-handle"
      style={{ left: `${t * 100}%` }}
      role="slider"
      tabIndex={0}
      aria-label={which === 0 ? COPY.filter.min : COPY.filter.max}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={formatValue(variable, value)}
      onKeyDown={onHandleKey(which)}
    />
  );

  return (
    <div className="filter-popover">
      <div
        className="filter-plot"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={(event) => {
          if (!dragging.current) event.currentTarget.classList.remove("over-band");
        }}
        // Double-clicking the plot shows every value again.
        onDoubleClick={() => onChange(null)}
      >
        <div className="filter-bars" role="img" aria-label={COPY.filter.histogram}>
          {bins.map((count, i) => {
            const inside = (i + 1) / bins.length > loT && i / bins.length < hiT;
            return (
              <div
                key={i}
                className={inside ? "filter-bar inside" : "filter-bar"}
                style={{ height: `${(height(count) / tallest) * 100}%` }}
              />
            );
          })}
        </div>
        <div className="filter-track" ref={track}>
          <div className="filter-band" style={{ left: `${loT * 100}%`, width: `${(hiT - loT) * 100}%` }} />
          {handle(0, loT, lo)}
          {handle(1, hiT, hi)}
        </div>
      </div>
      <div className="filter-values">
        <ValueInput label={COPY.filter.min} value={lo} variable={variable} left={loLeft} onCommit={(v) => setHandle(0, v)} />
        <ValueInput label={COPY.filter.max} value={hi} variable={variable} left={hiLeft} onCommit={(v) => setHandle(1, v)} />
      </div>
    </div>
  );
}
