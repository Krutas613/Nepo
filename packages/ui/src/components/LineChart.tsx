import { useRef, useState, type ReactElement } from 'react';
import { useElementSize } from './useElementSize.js';

export interface ChartPoint {
  x: number;
  y: number;
}

export interface LineChartProps {
  points: readonly ChartPoint[];
  height?: number;
  formatY: (y: number) => string;
  formatX: (x: number) => string;
  'aria-label': string;
  /** Dashed horizontal comparison line (e.g. a base price). */
  baseline?: { y: number; label: string };
}

/** Round-number ticks spanning [min, max] (about `target` of them). */
export function niceTicks(min: number, max: number, target = 4): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / target;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / pow;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow;
  const ticks: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) ticks.push(v);
  return ticks;
}

const M = { top: 8, right: 12, bottom: 22, left: 76 };

/** The point whose x is closest to `x` (points are in ascending x). */
function nearest(points: readonly ChartPoint[], x: number): ChartPoint | undefined {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((points[mid]?.x ?? 0) < x) lo = mid + 1;
    else hi = mid;
  }
  const a = points[lo - 1];
  const b = points[lo];
  return a !== undefined && b !== undefined && x - a.x < b.x - x ? a : b;
}

/** Minimal dependency-free SVG line chart: one series, grid, end labels. Theme via CSS vars. */
export function LineChart({
  points,
  height = 180,
  formatY,
  formatX,
  baseline,
  ...rest
}: LineChartProps): ReactElement {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(box, { width: 600, height });
  const w = Math.max(200, width);
  const innerW = w - M.left - M.right;
  const innerH = height - M.top - M.bottom;

  let body: ReactElement | null = null;
  if (points.length >= 2) {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const flat = maxY === minY && (baseline === undefined || baseline.y === minY);
    const flatValue = minY;
    if (baseline !== undefined) {
      minY = Math.min(minY, baseline.y);
      maxY = Math.max(maxY, baseline.y);
    }
    if (flat) {
      // A constant series: centre it in a window of +-5% and label just its value.
      const half = Math.max(1, Math.abs(minY) * 0.05);
      maxY += half;
      minY -= half;
    } else {
      const pad = (maxY - minY) * 0.06;
      minY -= pad;
      maxY += pad;
    }
    const sx = (x: number): number => M.left + ((x - minX) / Math.max(1, maxX - minX)) * innerW;
    const sy = (y: number): number => M.top + (1 - (y - minY) / (maxY - minY)) * innerH;
    // Decimate to about 2 points per pixel column; the buffer can hold thousands.
    const stride = Math.max(1, Math.floor(points.length / (innerW * 2)));
    const path: string[] = [];
    for (let i = 0; i < points.length; i += stride) {
      const p = points[i];
      if (p !== undefined)
        path.push(`${path.length === 0 ? 'M' : 'L'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`);
    }
    const last = points[points.length - 1];
    if (last !== undefined && (points.length - 1) % stride !== 0) {
      path.push(`L${sx(last.x).toFixed(1)},${sy(last.y).toFixed(1)}`);
    }
    body = (
      <>
        {(flat ? [flatValue] : niceTicks(minY, maxY)).map((t) => (
          <g key={t}>
            <line className="chart-grid" x1={M.left} x2={w - M.right} y1={sy(t)} y2={sy(t)} />
            <text
              className="chart-label"
              x={M.left - 6}
              y={sy(t)}
              textAnchor="end"
              dominantBaseline="middle"
            >
              {formatY(t)}
            </text>
          </g>
        ))}
        <text className="chart-label" x={M.left} y={height - 6} textAnchor="start">
          {formatX(minX)}
        </text>
        <text className="chart-label" x={w - M.right} y={height - 6} textAnchor="end">
          {formatX(maxX)}
        </text>
        {baseline !== undefined && (
          <g>
            <line
              className="chart-baseline"
              x1={M.left}
              x2={w - M.right}
              y1={sy(baseline.y)}
              y2={sy(baseline.y)}
            />
            <text className="chart-label" x={w - M.right} y={sy(baseline.y) - 4} textAnchor="end">
              {baseline.label}
            </text>
          </g>
        )}
        <path className="chart-line" d={path.join('')} />
        {last !== undefined && (
          <circle className="chart-dot" cx={sx(last.x)} cy={sy(last.y)} r={3} />
        )}
        {(() => {
          const p = hover === null ? undefined : nearest(points, minX + hover * (maxX - minX));
          if (p === undefined) return null;
          const left = sx(p.x) > M.left + innerW / 2;
          return (
            <g pointerEvents="none">
              <line
                className="chart-cursor"
                x1={sx(p.x)}
                x2={sx(p.x)}
                y1={M.top}
                y2={M.top + innerH}
              />
              <circle className="chart-dot" cx={sx(p.x)} cy={sy(p.y)} r={4} />
              <text
                className="chart-tip"
                x={sx(p.x) + (left ? -8 : 8)}
                y={M.top + 10}
                textAnchor={left ? 'end' : 'start'}
              >
                {`${formatY(p.y)}  ${formatX(p.x)}`}
              </text>
            </g>
          );
        })()}
        <rect
          x={M.left}
          y={M.top}
          width={innerW}
          height={innerH}
          fill="transparent"
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setHover((e.clientX - box.left) / Math.max(1, box.width));
          }}
          onPointerLeave={() => {
            setHover(null);
          }}
        />
      </>
    );
  }

  return (
    <div ref={box} className="chart" style={{ height }}>
      <svg width={w} height={height} role="img" aria-label={rest['aria-label']}>
        {body ?? (
          <text className="chart-label" x={w / 2} y={height / 2} textAnchor="middle">
            Not enough data yet
          </text>
        )}
      </svg>
    </div>
  );
}
