"use client";

import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const data = [
  { month: "Jun", members: 180, reviews: 420 },
  { month: "Jul", members: 410, reviews: 1180 },
  { month: "Aug", members: 690, reviews: 2460 },
  { month: "Sep", members: 920, reviews: 3980 },
  { month: "Oct", members: 1091, reviews: 5244 },
];

function Tip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { value: number; dataKey: string }[];
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const members = payload.find((item) => item.dataKey === "members")?.value;
  const reviews = payload.find((item) => item.dataKey === "reviews")?.value;
  return (
    <div className="rounded-[10px] border border-[#eeeff1] bg-white px-3 py-2 shadow-[0_12px_32px_-16px_rgba(16,16,16,0.35)]">
      <p className="mono text-[11px] tracking-[0.04em] text-[#00766c]">{label} 2026</p>
      <p className="mt-1.5 text-[13px] font-semibold tracking-[-0.02em] text-[#14171c]">
        {members?.toLocaleString()} members
      </p>
      <p className="text-[12px] font-medium text-[#5f6978]">{reviews?.toLocaleString()} reviews</p>
    </div>
  );
}

export function ProofChart() {
  return (
    <div className="relative mt-10 h-[240px] w-full sm:h-[280px]">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 12, right: 8, left: -18, bottom: 0 }}>
          <defs>
            <linearGradient id="membersFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#00766c" stopOpacity={0.22} />
              <stop offset="100%" stopColor="#00766c" stopOpacity={0.02} />
            </linearGradient>
            <linearGradient id="reviewsFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#14171c" stopOpacity={0.1} />
              <stop offset="100%" stopColor="#14171c" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#eeeff1" strokeDasharray="3 6" vertical={false} />
          <XAxis
            dataKey="month"
            axisLine={false}
            tickLine={false}
            tick={{ fill: "#8b95a5", fontSize: 12, fontWeight: 500 }}
            dy={8}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={{ fill: "#8b95a5", fontSize: 11, fontWeight: 500 }}
            tickFormatter={(value: number) => (value >= 1000 ? `${Math.round(value / 100) / 10}k` : `${value}`)}
            width={42}
          />
          <Tooltip content={<Tip />} cursor={{ stroke: "#00766c", strokeWidth: 1, strokeDasharray: "4 4" }} />
          <Area
            type="monotone"
            dataKey="reviews"
            stroke="#14171c"
            strokeWidth={1.5}
            fill="url(#reviewsFill)"
            activeDot={{ r: 4, fill: "#14171c", strokeWidth: 0 }}
          />
          <Area
            type="monotone"
            dataKey="members"
            stroke="#00766c"
            strokeWidth={2}
            fill="url(#membersFill)"
            activeDot={{ r: 5, fill: "#00766c", stroke: "#fff", strokeWidth: 2 }}
          />
        </AreaChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-4 text-[12px] font-medium text-[#5f6978]">
        <span className="inline-flex items-center gap-1.5">
          <i className="h-2 w-2 rounded-full bg-[#00766c]" /> Members
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="h-2 w-2 rounded-full bg-[#14171c]" /> Reviews
        </span>
      </div>
    </div>
  );
}
