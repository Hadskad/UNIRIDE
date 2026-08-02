'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DeepHealthTrafficPoint } from '@/types/observability';

function formatAxisTime(timestamp: string) {
  const value = new Date(timestamp);
  return Number.isNaN(value.getTime())
    ? timestamp
    : new Intl.DateTimeFormat('en-NG', { hour: 'numeric', minute: '2-digit' }).format(value);
}

export function TrafficChart({ points }: { points: DeepHealthTrafficPoint[] }) {
  if (points.length === 0) {
    return <div className="flex h-44 items-center justify-center text-sm text-slate-500">No traffic data is available for this period.</div>;
  }

  return <div className="h-44" aria-label="Traffic overview chart">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={points} margin={{ top: 8, right: 4, bottom: 0, left: -20 }}>
        <CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" />
        <XAxis dataKey="timestamp" tickFormatter={formatAxisTime} tickLine={false} axisLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} minTickGap={28} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} />
        <Tooltip labelFormatter={(label) => formatAxisTime(String(label))} formatter={(value) => [value == null ? '—' : Number(value).toLocaleString(), 'Requests']} cursor={{ fill: '#eff6ff' }} contentStyle={{ borderRadius: 8, borderColor: '#e2e8f0', fontSize: 12 }} />
        <Bar dataKey="requestCount" name="Requests" fill="#3b82f6" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
