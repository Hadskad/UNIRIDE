'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ObservabilityRoutePerformance } from '@/types/observability';

export function TrafficChart({ routes }: { routes: ObservabilityRoutePerformance[] }) {
  if (!routes.length) return <div className="flex h-44 items-center justify-center text-sm text-slate-500">No route metrics have been recorded in this window.</div>;
  return <div className="h-44" aria-label="Route request volume chart"><ResponsiveContainer width="100%" height="100%"><BarChart data={routes} margin={{ top: 8, right: 4, bottom: 0, left: -20 }}><CartesianGrid vertical={false} stroke="#e2e8f0" strokeDasharray="3 3" /><XAxis dataKey="route" tickLine={false} axisLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} minTickGap={32} /><YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: '#94a3b8', fontSize: 11 }} /><Tooltip formatter={(value) => [value == null ? '—' : Number(value).toLocaleString(), 'Requests']} cursor={{ fill: '#eff6ff' }} contentStyle={{ borderRadius: 8, borderColor: '#e2e8f0', fontSize: 12 }} /><Bar dataKey="requestCount" name="Requests" fill="#3b82f6" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>;
}
