"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { moneyCompact } from "@/lib/format";

/** Charts draw at their real pixel size, so text and strokes never stretch. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Room on the right for the axis labels, so no line or bar runs under them. */
const GUTTER = 46;

/** A handful of round numbers covering the data. */
function ticks(min: number, max: number, count = 4): number[] {
  if (min === max) return [min];
  const rough = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? rough;
  const out: number[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 0.01; t += step) out.push(t);
  return out;
}

export type Point = { label: string; value: number };

export function AreaChart({ points, height = 220, onHover, describe, color = "var(--accent)", compare, guide, format = moneyCompact, markers }: {
  points: Point[]; height?: number; onHover?: (index: number | null) => void; describe: string; color?: string;
  /** A second line on the same scale, such as a benchmark. */
  compare?: Point[];
  /** A dashed reference, such as an even spending pace. */
  guide?: Point[];
  format?: (n: number) => string;
  /** Buy and sell marks on the price line. */
  markers?: { index: number; side: "buy" | "sell" }[];
}) {
  const [ref, width] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  const values = [...points, ...(compare ?? []), ...(guide ?? [])].map((p) => p.value);
  const lo = values.length ? Math.min(...values) : 0;
  const hi = values.length ? Math.max(...values) : 1;
  const pad = (hi - lo) * 0.12 || Math.abs(hi) * 0.05 || 1;
  const [min, max] = [lo - pad, hi + pad];
  const top = 8;
  const bottom = height - 24;
  const plot = Math.max(0, width - GUTTER);
  const x = (i: number) => (points.length < 2 ? plot / 2 : (i / (points.length - 1)) * plot);
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - top);
  const pathOf = (series: Point[]) => series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join("");
  const line = pathOf(points);

  const hover = (i: number | null) => {
    setAt(i);
    onHover?.(i);
  };
  const move = (clientX: number, box: DOMRect) =>
    hover(Math.max(0, Math.min(points.length - 1, Math.round(((clientX - box.left) / plot) * (points.length - 1)))));
  const labels = width > 0 ? Array.from({ length: Math.min(points.length, width < 420 ? 3 : 5) }, (_, i, a = Math.min(points.length, width < 420 ? 3 : 5)) => Math.round((i / Math.max(1, a - 1)) * (points.length - 1))) : [];
  const shown = at === null ? null : points[Math.min(at, points.length - 1)];

  return (
    <div ref={ref} className="relative w-full min-w-0 select-none" style={{ height }}>
      {width > 0 && points.length === 0 && <p className="flex h-full items-center justify-center text-sm text-muted">Nothing to chart yet.</p>}
      {width > 0 && points.length > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={describe}
          tabIndex={0}
          className="block touch-pan-y rounded"
          onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerDown={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={() => hover(null)}
          onBlur={() => hover(null)}
          onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const from = at ?? points.length - 1;
            hover(Math.max(0, Math.min(points.length - 1, from + (e.key === "ArrowLeft" ? -1 : 1))));
          }}
        >
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity="0.28" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {ticks(min, max).map((t) => (
            <g key={t}>
              <line x1={0} x2={plot} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray="2 4" />
              <text x={width} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{format(t)}</text>
            </g>
          ))}
          <path d={`${line}L${x(points.length - 1)},${bottom}L${x(0)},${bottom}Z`} fill={`url(#${id})`} />
          <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {guide && guide.length > 1 && <path d={pathOf(guide)} fill="none" stroke="var(--muted)" strokeWidth={1.5} strokeDasharray="4 4" />}
          {compare && compare.length > 1 && <path d={pathOf(compare)} fill="none" stroke="var(--warn)" strokeWidth={1.75} strokeLinejoin="round" />}
          {markers?.map((m, n) => {
            const i = Math.max(0, Math.min(points.length - 1, m.index));
            const buy = m.side === "buy";
            return <circle key={n} cx={x(i)} cy={y(points[i].value)} r={4.5} fill={buy ? "var(--accent)" : "var(--good)"} stroke="var(--surface)" strokeWidth={1.5}><title>{buy ? "Buy" : "Sell"}</title></circle>;
          })}
          {labels.map((i, n) => (
            <text key={n} x={x(i)} y={height - 6} fontSize={11} fill="var(--muted)" textAnchor={n === 0 ? "start" : n === labels.length - 1 ? "end" : "middle"}>
              {points[i].label}
            </text>
          ))}
          {shown && at !== null && (
            <g>
              <line x1={x(at)} x2={x(at)} y1={top} y2={bottom} stroke="var(--muted)" />
              <circle cx={x(at)} cy={y(shown.value)} r={5} fill={color} stroke="var(--surface)" strokeWidth={2} />
              <g transform={`translate(${Math.min(Math.max(x(at) - 46, 0), Math.max(0, plot - 92))}, ${Math.max(0, y(shown.value) - 28)})`}>
                <rect width={92} height={22} rx={4} fill="var(--raised)" stroke="var(--line)" />
                <text x={46} y={15} textAnchor="middle" fontSize={11} fill="var(--text)">{format(shown.value)}</text>
              </g>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

export type Bar = { key: string; label: string; values: { value: number; color: string; name: string }[] };

/** Grouped bars. Values may be negative. */
export function BarChart({ bars, height = 220, describe, selected, onSelect, format = moneyCompact, stacked = false }: {
  bars: Bar[]; height?: number; describe: string; selected?: string; onSelect?: (key: string) => void; format?: (n: number) => string; stacked?: boolean;
}) {
  const [ref, width] = useWidth();
  const all = stacked
    ? bars.map((b) => b.values.reduce((sum, v) => sum + Math.max(0, v.value), 0))
    : bars.flatMap((b) => b.values.map((v) => v.value));
  const max = Math.max(0, ...all) * 1.08 || 1;
  const min = Math.min(0, ...all) * 1.08;
  const bottom = height - 24;
  const y = (v: number) => bottom - ((v - min) / (max - min)) * (bottom - 8);
  const plot = Math.max(0, width - GUTTER);
  const slot = plot / Math.max(1, bars.length);
  const count = bars[0]?.values.length ?? 1;
  const w = Math.max(3, Math.min(20, (slot * 0.66) / count - 2));
  const every = Math.ceil(38 / Math.max(1, slot));
  return (
    <div ref={ref} className="w-full min-w-0" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={describe} className="block">
          {ticks(min, max).map((t) => (
            <g key={t}>
              <line x1={0} x2={plot} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeDasharray={t === 0 ? undefined : "2 4"} />
              {t !== 0 && <text x={width} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">{format(t)}</text>}
            </g>
          ))}
          {bars.map((b, i) => {
            const cx = i * slot + slot / 2;
            const dim = selected !== undefined && selected !== b.key;
            const title = `${b.label}: ${b.values.map((v) => `${v.name} ${format(v.value)}`).join(", ")}`;
            return (
              <g
                key={b.key}
                role={onSelect ? "button" : "img"}
                tabIndex={onSelect ? 0 : undefined}
                aria-label={title}
                aria-pressed={onSelect ? selected === b.key : undefined}
                onClick={() => onSelect?.(b.key)}
                onKeyDown={(e) => {
                  if (onSelect && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onSelect(b.key);
                  }
                }}
                className="outline-none [&:focus-visible>rect:first-of-type]:fill-raised"
              >
                <title>{title}</title>
                <rect x={i * slot} y={0} width={slot} height={height} rx={6} fill={selected === b.key ? "var(--raised)" : "transparent"} opacity={0.6} />
                {stacked ? (() => {
                  let top = 0;
                  const barW = Math.max(6, Math.min(28, slot * 0.55));
                  return b.values.filter((v) => v.value > 0).map((v) => {
                    const y1 = y(top + v.value);
                    const y0 = y(top);
                    top += v.value;
                    return <rect key={v.name} x={cx - barW / 2} y={y1} width={barW} height={Math.max(1, y0 - y1)} fill={v.color} opacity={dim ? 0.45 : 1} />;
                  });
                })() : b.values.map((v, n) => (
                  <rect
                    key={v.name}
                    x={cx - (count * (w + 2)) / 2 + n * (w + 2) + 1}
                    y={Math.min(y(v.value), y(0))}
                    width={w}
                    height={Math.max(1, Math.abs(y(v.value) - y(0)))}
                    rx={Math.min(3, w / 2)}
                    fill={v.color}
                    opacity={dim ? 0.45 : 1}
                  />
                ))}
                {(bars.length - 1 - i) % every === 0 && (
                  <text x={cx} y={height - 6} textAnchor="middle" fontSize={11} fill={selected === b.key ? "var(--text)" : "var(--muted)"}>{b.label}</text>
                )}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

export type SliceData = { key: string; label: string; value: number; color: string };

export function Donut({ slices, size = 168, children, describe }: { slices: SliceData[]; size?: number; children?: ReactNode; describe: string }) {
  const positive = slices.filter((s) => s.value > 0);
  const total = positive.reduce((s, x) => s + x.value, 0);
  const r = size / 2 - 11;
  const c = 2 * Math.PI * r;
  const starts = positive.map((_, i) => positive.slice(0, i).reduce((s, x) => s + x.value, 0) / (total || 1));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} role="img" aria-label={describe} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--raised)" strokeWidth={18} />
        {positive.map((s, i) => {
          const len = (s.value / total) * c;
          const gap = positive.length > 1 ? Math.min(2, len / 3) : 0;
          return (
            <circle key={s.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={18}
              strokeDasharray={`${Math.max(0.5, len - gap)} ${c}`} strokeDashoffset={-starts[i] * c}>
              <title>{s.label}</title>
            </circle>
          );
        })}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function StackBar({ slices, className, describe }: { slices: SliceData[]; className?: string; describe: string }) {
  const total = slices.reduce((s, x) => s + Math.max(0, x.value), 0);
  return (
    <div role="img" aria-label={describe} className={`flex h-3 gap-0.5 overflow-hidden rounded-full bg-raised ${className ?? ""}`}>
      {total > 0 && slices.filter((s) => s.value > 0).map((s) => (
        <div key={s.key} title={s.label} style={{ width: `${(s.value / total) * 100}%`, background: s.color, minWidth: 3 }} />
      ))}
    </div>
  );
}

export const PALETTE = ["var(--accent)", "var(--good)", "var(--warn)", "var(--muted)", "#7a7a7a", "#5c5c5c", "var(--bad)", "#cfcfcf", "#8f8f8f", "#3f3f3f"];
