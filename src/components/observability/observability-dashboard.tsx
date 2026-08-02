import { ArrowDownRight, ArrowUpRight, Clock3, Database, Gauge, Server, ShieldCheck, TriangleAlert, Wifi } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DeepHealthResponse, DeepHealthMetric, DeepHealthInfrastructureResource, HealthStatus } from '@/types/observability';
import { StatusBadge, statusLabel } from './status-badge';
import { TrafficChart } from './traffic-chart';

function number(value: number | null, suffix = '') {
  return value == null ? '—' : `${new Intl.NumberFormat('en-NG', { maximumFractionDigits: 2 }).format(value)}${suffix}`;
}

function ServiceIcon({ status }: { status: HealthStatus }) {
  return status === 'unhealthy' || status === 'degraded' ? <TriangleAlert className="size-4" /> : <Wifi className="size-4" />;
}

function Metric({ label, metric, suffix = '' }: { label: string; metric: DeepHealthMetric; suffix?: string }) {
  const isIncrease = (metric.changePercent ?? 0) > 0;
  return <div><p className="text-xs text-slate-500">{label}</p><p className="mt-1 text-lg font-semibold text-slate-900">{number(metric.value, suffix)}</p>{metric.changePercent != null && <p className={`mt-1 flex items-center gap-0.5 text-xs ${isIncrease ? 'text-rose-600' : 'text-emerald-600'}`}>{isIncrease ? <ArrowUpRight className="size-3" /> : <ArrowDownRight className="size-3" />}{number(Math.abs(metric.changePercent), '%')}</p>}</div>;
}

function InfrastructureIcon({ resource }: { resource: DeepHealthInfrastructureResource }) {
  return resource.type === 'database' ? <Database className="size-4" /> : <Server className="size-4" />;
}

export function ObservabilityDashboard({ data }: { data: DeepHealthResponse }) {
  const { summary, services, traffic, apiPerformance, keyMetrics, infrastructure, recentEvents } = data;
  return <>
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <SummaryCard label="System health" value={statusLabel(summary.status)} detail={summary.statusMessage} icon={<ShieldCheck className="size-5" />} iconClass="text-emerald-600" />
      <SummaryCard label="API requests" value={number(summary.apiRequestCount)} detail={summary.apiRequestChangePercent == null ? 'Change unavailable' : `${summary.apiRequestChangePercent > 0 ? '+' : ''}${number(summary.apiRequestChangePercent, '%')} from prior period`} icon={<Gauge className="size-5" />} iconClass="text-blue-600" />
      <SummaryCard label="Active alerts" value={number(summary.activeAlertCount)} detail={`${number(summary.alertsRequiringAttention)} require attention`} icon={<TriangleAlert className="size-5" />} iconClass="text-amber-500" />
      <SummaryCard label="Service uptime" value={number(summary.uptimePercent, '%')} detail={summary.uptimePeriodLabel} icon={<Clock3 className="size-5" />} iconClass="text-violet-600" />
    </section>

    <section className="grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.9fr)]">
      <Card className="gap-4 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>Service status</CardTitle><p className="text-sm text-slate-500">Live availability and response time</p></CardHeader><CardContent className="grid gap-3 px-5 sm:grid-cols-2">{services.length ? services.map((service) => <div key={service.id} className="flex items-center gap-3 rounded-lg border border-slate-100 p-3"><div className="rounded-lg bg-slate-50 p-2 text-slate-500"><ServiceIcon status={service.status} /></div><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-slate-800">{service.name}</p><p className="truncate text-xs text-slate-500">{service.message ?? (service.averageResponseMs == null ? 'Response time unavailable' : `${number(service.averageResponseMs)} ms avg. response`)}{service.uptimePercent != null ? ` · ${number(service.uptimePercent, '%')} uptime` : ''}</p></div><StatusBadge status={service.status} /></div>) : <EmptyState message="No service health checks were returned." />}</CardContent></Card>
      <Card className="gap-4 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>Traffic overview</CardTitle><p className="text-sm text-slate-500">Requests reported by the health service</p></CardHeader><CardContent className="px-5"><TrafficChart points={traffic} /></CardContent></Card>
    </section>

    <section className="grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.9fr)]">
      <Card className="gap-4 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>API performance</CardTitle><p className="mt-1 text-sm text-slate-500">Endpoint volume, latency, and error rate</p></CardHeader><CardContent className="overflow-x-auto px-0">{apiPerformance.length ? <table className="min-w-[650px] w-full text-left text-sm"><thead className="border-y border-slate-100 bg-slate-50 text-xs text-slate-500"><tr>{['Endpoint', 'Requests', 'Latency', 'Error rate', 'Status'].map((heading) => <th key={heading} className="px-5 py-3 font-medium">{heading}</th>)}</tr></thead><tbody>{apiPerformance.map((endpoint) => <tr key={`${endpoint.method}-${endpoint.path}`} className="border-b border-slate-50"><td className="px-5 py-3"><span className={`mr-2 text-xs font-semibold ${endpoint.method === 'GET' ? 'text-emerald-600' : 'text-violet-600'}`}>{endpoint.method}</span><span className="font-mono text-xs text-slate-700">{endpoint.path}</span></td><td className="px-5 py-3 text-slate-600">{number(endpoint.requestCount)}</td><td className="px-5 py-3 text-slate-600">{number(endpoint.averageLatencyMs, ' ms')}</td><td className="px-5 py-3 text-slate-600">{number(endpoint.errorRatePercent, '%')}</td><td className="px-5 py-3"><StatusBadge status={endpoint.status} /></td></tr>)}</tbody></table> : <EmptyState message="No endpoint performance data was returned." />}</CardContent></Card>
      <div className="space-y-5"><Card className="gap-3 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>Key metrics</CardTitle></CardHeader><CardContent className="grid grid-cols-2 gap-4 px-5"><Metric label="P95 latency" metric={keyMetrics.p95LatencyMs} suffix=" ms" /><Metric label="Error rate" metric={keyMetrics.errorRatePercent} suffix="%" /><Metric label="Queue depth" metric={keyMetrics.queueDepth} /><Metric label="DB connections" metric={keyMetrics.databaseConnectionsPercent} suffix="%" /></CardContent></Card><Card className="gap-2 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>Infrastructure</CardTitle></CardHeader><CardContent className="space-y-3 px-5">{infrastructure.length ? infrastructure.map((resource) => <div key={resource.id} className="flex items-center justify-between gap-3 text-sm"><span className="min-w-0 flex items-center gap-2 text-slate-600"><InfrastructureIcon resource={resource} /><span className="truncate">{resource.name}{resource.detail ? ` · ${resource.detail}` : ''}</span></span><StatusBadge status={resource.status} /></div>) : <EmptyState message="No infrastructure checks were returned." />}</CardContent></Card></div>
    </section>

    <Card className="gap-4 border border-slate-200 py-5 shadow-none"><CardHeader className="px-5"><CardTitle>Recent events</CardTitle><p className="mt-1 text-sm text-slate-500">Latest application and infrastructure activity</p></CardHeader><CardContent className="overflow-x-auto px-0">{recentEvents.length ? <table className="min-w-[640px] w-full text-left text-sm"><tbody>{recentEvents.map((event) => <tr key={event.id} className="border-t border-slate-100"><td className="px-5 py-3 font-mono text-xs text-slate-400">{formatEventTime(event.occurredAt)}</td><td className="px-5 py-3 font-medium text-slate-700">{event.source}</td><td className="px-5 py-3 text-slate-500">{event.message}</td><td className="px-5 py-3"><StatusBadge status={event.status} /></td></tr>)}</tbody></table> : <EmptyState message="No recent events were returned." />}</CardContent></Card>
  </>;
}

function SummaryCard({ label, value, detail, icon, iconClass }: { label: string; value: string; detail: string; icon: React.ReactNode; iconClass: string }) { return <Card className="gap-3 border border-slate-200 py-4 shadow-none"><CardContent className="flex items-start justify-between"><div className="min-w-0"><p className="text-sm text-slate-500">{label}</p><p className="mt-1 truncate text-2xl font-semibold text-slate-900">{value}</p><p className="mt-1 truncate text-xs text-slate-500">{detail}</p></div><div className={`rounded-lg bg-slate-50 p-2.5 ${iconClass}`}>{icon}</div></CardContent></Card>; }
function EmptyState({ message }: { message: string }) { return <p className="px-5 py-6 text-center text-sm text-slate-500">{message}</p>; }
function formatEventTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('en-NG', { hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(date); }
