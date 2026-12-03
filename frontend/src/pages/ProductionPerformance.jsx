import React, { useMemo, useState } from 'react';
import { CheckCircle2, Clock, Gauge, AlertTriangle, Wrench, Timer, Users, Cog, Info } from 'lucide-react';
import { buildPerformance } from './performanceCalc';

const fmtDur = (min) => {
  const v = Math.round(min || 0);
  if (v < 60) return `${v}m`;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};
const dateText = (baseDate, n) =>
  new Date(new Date(`${baseDate}T00:00:00`).getTime() + n * 86400000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

const PERIODS = [
  { id: 'day', label: 'Selected day', days: 1 },
  { id: 'week', label: 'Last 7 days', days: 7 },
  { id: 'month', label: 'Last 30 days', days: 30 }
];

const Kpi = ({ icon: Icon, label, value, sub, tone = 'indigo' }) => {
  const tones = { indigo: 'bg-indigo-50 text-indigo-600', emerald: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-600', rose: 'bg-rose-50 text-rose-600', sky: 'bg-sky-50 text-sky-600' };
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-3 flex items-center gap-3">
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${tones[tone]}`}><Icon size={18} /></div>
      <div className="min-w-0">
        <div className="text-[11px] text-slate-500 truncate">{label}</div>
        <div className="text-lg font-semibold text-slate-900 leading-tight">{value}</div>
        {sub && <div className="text-[11px] text-slate-400 truncate">{sub}</div>}
      </div>
    </div>
  );
};

const Section = ({ title, hint, children }) => (
  <div className="bg-white border border-slate-200 rounded-xl">
    <div className="px-4 py-2.5 border-b border-slate-100 text-sm font-medium text-slate-800">
      {title} {hint && <span className="text-xs font-normal text-slate-400">— {hint}</span>}
    </div>
    <div className="p-4">{children}</div>
  </div>
);

// efficiency chip: green at/above plan, amber a little below, red well below
const Eff = ({ v }) => {
  if (v == null) return <span className="text-slate-300">—</span>;
  const tone = v >= 100 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : v >= 85 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-rose-50 text-rose-700 border-rose-200';
  return <span className={`inline-block px-1.5 py-0.5 rounded border text-[11px] font-semibold ${tone}`}>{v.toFixed(0)}%</span>;
};
const Mins = ({ v, tone = 'rose', plus = true }) =>
  v > 0.5 ? <span className={tone === 'rose' ? 'text-rose-600 font-medium' : 'text-amber-600'}>{plus ? '+' : ''}{fmtDur(v)}</span> : <span className="text-slate-300">—</span>;

const Bar = ({ value, max, color = 'bg-rose-400' }) => (
  <div className="h-2 bg-slate-100 rounded-full overflow-hidden"><div className={`h-full ${color}`} style={{ width: `${max > 0 ? Math.max((value / max) * 100, value > 0 ? 3 : 0) : 0}%` }} /></div>
);

const ProductionPerformance = ({ rows, downtimes, shifts, machines, operators, baseDate, nowAbs, dayIdx, operatorOf, shiftLogs = [] }) => {
  const [period, setPeriod] = useState('day');
  const [shiftId, setShiftId] = useState('ALL');

  const days = PERIODS.find((p) => p.id === period).days;
  const toDay = dayIdx;
  const fromDay = dayIdx - (days - 1);

  const perf = useMemo(
    () => buildPerformance({ rows, downtimes, shifts, machines, operators, baseDate, nowAbs, fromDay, toDay, shiftId, operatorOf, shiftLogs }),
    [rows, downtimes, shifts, machines, operators, baseDate, nowAbs, fromDay, toDay, shiftId, operatorOf, shiftLogs]
  );
  const t = perf.totals;
  const rangeText = days === 1 ? dateText(baseDate, toDay) : `${dateText(baseDate, fromDay)} – ${dateText(baseDate, toDay)}`;
  const maxCause = Math.max(1, ...perf.topOperators.map((o) => o.delay + o.extra), ...perf.topMachines.map((m) => m.delay + m.dtBreak));
  const maxReason = Math.max(1, ...perf.reasons.map((r) => r.min));
  const noData = t.jobs === 0 && t.parts === 0 && t.actual === 0 && t.dtSched + t.dtBreak === 0;
  // finished jobs, plus shifts worked on a job that continues in the next shift
  const jobsCell = (r) => (
    <>
      {r.jobs}
      {r.parts > 0 && <span className="ml-1 text-[10px] text-indigo-600 whitespace-nowrap">+{r.parts} shift part{r.parts > 1 ? 's' : ''}</span>}
    </>
  );

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5">
          {PERIODS.map((p) => (
            <button key={p.id} onClick={() => setPeriod(p.id)} className={`px-3 h-7 rounded-md text-xs ${period === p.id ? 'bg-indigo-600 text-white font-medium' : 'text-slate-600 hover:bg-slate-50'}`}>{p.label}</button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>{rangeText}</span>
          <select value={shiftId} onChange={(e) => setShiftId(e.target.value)} className="h-8 px-2 rounded-md border border-slate-200 bg-white text-xs text-slate-700">
            <option value="ALL">All shifts</option>
            {shifts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <Kpi icon={CheckCircle2} label="Jobs completed" value={t.jobs} sub={`${t.qty} pcs`} tone="emerald" />
        <Kpi icon={Clock} label="Planned vs actual" value={`${fmtDur(t.planned)} / ${fmtDur(t.actual)}`} sub="work planned / time taken" />
        <Kpi icon={Gauge} label="Efficiency" value={t.eff == null ? '—' : `${t.eff.toFixed(0)}%`} sub="planned ÷ actual" tone={t.eff == null || t.eff >= 100 ? 'emerald' : t.eff >= 85 ? 'amber' : 'rose'} />
        <Kpi icon={Timer} label="Extra time" value={fmtDur(t.extra)} sub={`${fmtDur(t.saved)} saved on other jobs`} tone="amber" />
        <Kpi icon={AlertTriangle} label="Late jobs" value={t.late} sub={t.delay > 0 ? `${fmtDur(t.delay)} total delay` : 'finished on plan'} tone="rose" />
        <Kpi icon={Wrench} label="Downtime" value={fmtDur(t.dtSched + t.dtBreak)} sub={`${fmtDur(t.dtBreak)} breakdown • ${fmtDur(t.dtSched)} scheduled`} tone="sky" />
      </div>

      {noData && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg px-4 py-3">
          No work recorded in this period. Jobs marked <b>Done</b> and shifts saved with <b>Complete this shift</b> appear here.
        </div>
      )}

      {/* Operator efficiency */}
      <Section title="Operator performance" hint="work completed in each shift, extra time, delay and downtime on their machines">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                {['Operator', 'Shift', 'Jobs', 'Qty', 'Planned', 'Actual', 'Efficiency', 'Extra time', 'Late jobs', 'Delay caused', 'Late start', 'Downtime on machines'].map((h) => <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {perf.operatorRows.map((r) => (
                <tr key={`${r.operatorId}-${r.shiftId}`} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-800 whitespace-nowrap"><Users size={12} className="inline mr-1 text-slate-400" />{r.name}</td>
                  <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{r.shiftName}</td>
                  <td className="py-2 pr-3">{jobsCell(r)}</td>
                  <td className="py-2 pr-3">{r.qty}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.planned)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.actual)}</td>
                  <td className="py-2 pr-3"><Eff v={r.eff} /></td>
                  <td className="py-2 pr-3 whitespace-nowrap"><Mins v={r.extra} tone="amber" /></td>
                  <td className="py-2 pr-3">{r.late || <span className="text-slate-300">—</span>}</td>
                  <td className="py-2 pr-3 whitespace-nowrap"><Mins v={r.delay} /></td>
                  <td className="py-2 pr-3 whitespace-nowrap"><Mins v={r.lateStart} tone="amber" /></td>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {r.dtSched + r.dtBreak > 0.5
                      ? <span className="text-sky-700">{fmtDur(r.dtBreak + r.dtSched)} <span className="text-slate-400">({fmtDur(r.dtBreak)} breakdown)</span></span>
                      : <span className="text-slate-300">—</span>}
                  </td>
                </tr>
              ))}
              {!perf.operatorRows.length && <tr><td colSpan={12} className="py-6 text-center text-slate-400">No operator data in this period</td></tr>}
            </tbody>
          </table>
        </div>
      </Section>

      {/* Machine performance */}
      <Section title="Machine performance" hint="by shift">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                {['Machine', 'Shift', 'Jobs', 'Planned', 'Actual', 'Efficiency', 'Extra time', 'Delay caused', 'Scheduled downtime', 'Breakdown'].map((h) => <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {perf.machineRows.map((r) => (
                <tr key={`${r.machineId}-${r.shiftId}`} className="border-b border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-800 whitespace-nowrap"><Cog size={12} className="inline mr-1 text-slate-400" />{r.name}</td>
                  <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{r.shiftName}</td>
                  <td className="py-2 pr-3">{jobsCell(r)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.planned)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.actual)}</td>
                  <td className="py-2 pr-3"><Eff v={r.eff} /></td>
                  <td className="py-2 pr-3 whitespace-nowrap"><Mins v={r.extra} tone="amber" /></td>
                  <td className="py-2 pr-3 whitespace-nowrap"><Mins v={r.delay} /></td>
                  <td className="py-2 pr-3 whitespace-nowrap">{r.dtSched > 0.5 ? <span className="text-amber-700">{fmtDur(r.dtSched)}</span> : <span className="text-slate-300">—</span>}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{r.dtBreak > 0.5 ? <span className="text-rose-600 font-medium">{fmtDur(r.dtBreak)}</span> : <span className="text-slate-300">—</span>}</td>
                </tr>
              ))}
              {!perf.machineRows.length && <tr><td colSpan={10} className="py-6 text-center text-slate-400">No machine data in this period</td></tr>}
            </tbody>
          </table>
        </div>
      </Section>

      {/* What is causing the delays */}
      <div className="grid lg:grid-cols-3 gap-4">
        <Section title="Operators behind the delay" hint="delay + extra time">
          <div className="space-y-2.5">
            {perf.topOperators.map((o) => (
              <div key={o.operatorId}>
                <div className="flex justify-between text-xs mb-1"><span className="font-medium text-slate-700">{o.name}</span><span className="text-slate-500">{fmtDur(o.delay)} delay • {fmtDur(o.extra)} extra</span></div>
                <Bar value={o.delay + o.extra} max={maxCause} color="bg-rose-400" />
              </div>
            ))}
            {!perf.topOperators.length && <div className="text-xs text-slate-400">No delay in this period</div>}
          </div>
        </Section>
        <Section title="Machines behind the delay" hint="delay + breakdown">
          <div className="space-y-2.5">
            {perf.topMachines.map((m) => (
              <div key={m.machineId}>
                <div className="flex justify-between text-xs mb-1"><span className="font-medium text-slate-700">{m.name}</span><span className="text-slate-500">{fmtDur(m.delay)} delay • {fmtDur(m.dtBreak)} breakdown</span></div>
                <Bar value={m.delay + m.dtBreak} max={maxCause} color="bg-amber-400" />
              </div>
            ))}
            {!perf.topMachines.length && <div className="text-xs text-slate-400">No delay in this period</div>}
          </div>
        </Section>
        <Section title="Downtime by reason" hint="all machines">
          <div className="space-y-2.5">
            {perf.reasons.map((r) => (
              <div key={r.reason}>
                <div className="flex justify-between text-xs mb-1"><span className="font-medium text-slate-700">{r.reason}</span><span className="text-slate-500">{fmtDur(r.min)}</span></div>
                <Bar value={r.min} max={maxReason} color="bg-sky-400" />
              </div>
            ))}
            {!perf.reasons.length && <div className="text-xs text-slate-400">No downtime in this period</div>}
          </div>
        </Section>
      </div>

      <div className="flex items-start gap-2 text-[11px] text-slate-500 bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
        <Info size={13} className="mt-0.5 flex-shrink-0" />
        <div>
          A job counts in the shift it <b>started</b> and on the day it <b>finished</b>. Efficiency = planned time ÷ actual time. Delay = finish later than the original plan; late start = start later than plan.
          Downtime is counted for the operator assigned to that machine in that shift.
          {perf.unrecorded > 0 && <> <b className="text-amber-700">{perf.unrecorded} finished job(s)</b> from before real times were saved are not included.</>}
        </div>
      </div>
    </div>
  );
};

export default ProductionPerformance;
