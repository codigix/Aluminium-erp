import React, { useEffect, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

const STATUS_STYLE = {
  PENDING: 'bg-slate-100 text-slate-600 border-slate-200',
  RUNNING: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  HOLD: 'bg-amber-50 text-amber-700 border-amber-200',
  DONE: 'bg-blue-50 text-blue-700 border-blue-200'
};
const STATUS_LABEL = { PENDING: 'Pending', RUNNING: 'Running', HOLD: 'Hold', DONE: 'Done' };

const qty = (v) => (v === null || v === undefined ? '—' : String(Number(Number(v).toFixed(2))));
const dur = (m) => {
  const n = Math.round(Number(m) || 0);
  if (n <= 0) return '0m';
  const h = Math.floor(n / 60);
  return h ? `${h}h ${n % 60}m` : `${n}m`;
};
const when = (dt) => {
  if (!dt) return '—';
  const [d, t] = String(dt).split(' ');
  const [y, mo, da] = d.split('-');
  let [h, mi] = (t || '00:00').split(':').map(Number);
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${da}-${mo}-${y} ${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')} ${ap}`;
};

const Badge = ({ status }) =>
  status ? <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${STATUS_STYLE[status] || STATUS_STYLE.PENDING}`}>{STATUS_LABEL[status] || status}</span> : null;

/**
 * Read-only view of what Production Scheduling has recorded for one job card operation.
 * Production entries are created ONLY on the Production Scheduling page; nothing can be entered here.
 * The data is read live (and refreshed every 15 s), so a shift entry saved, edited or deleted there shows up here.
 */
const JobCardProductionPanel = ({ jobCardId }) => {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!jobCardId) return undefined;
    let alive = true;
    const load = async () => {
      try {
        const token = localStorage.getItem('authToken');
        const res = await fetch(`${API_BASE}/job-cards/${jobCardId}/scheduling-sync`, { headers: { Authorization: `Bearer ${token}` } });
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) throw new Error(body.error || 'Could not load production data');
        setData(body);
        setError('');
      } catch (e) {
        if (alive) setError(e.message);
      }
    };
    setData(null);
    load();
    const timer = setInterval(load, 15000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [jobCardId]);

  if (error) return <div className="text-xs text-rose-600 bg-rose-50 border border-rose-100 rounded p-2">{error}</div>;
  if (!data) return <div className="text-xs text-slate-400 p-2">Loading production data…</div>;
  if (!data.linked) {
    return (
      <div className="border border-dashed border-slate-200 rounded p-3 text-xs text-slate-500">
        <b className="text-slate-700">Production Scheduling:</b> this operation is not scheduled yet. Once it is planned and worked on the Production Scheduling page, its shift-wise production shows here.
      </div>
    );
  }

  const s = data.summary;
  const overTime = s.varianceMin > 0;
  const timePct = s.plannedMin > 0 ? Math.min(Math.round((s.actualMin / s.plannedMin) * 100), 100) : 0;
  const showSetup = data.setups.length > 1 || data.setups.some((x) => x.setupNo > 0);

  return (
    <div className="border border-slate-200 rounded bg-white">
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-100">
        <div className="text-xs font-semibold text-slate-800">
          Production Scheduling <span className="font-normal text-slate-400">— live, view only</span>
        </div>
        <Badge status={data.status} />
      </div>

      <div className="p-3 space-y-3">
        {/* Quantities + progress */}
        <div>
          <div className="grid grid-cols-5 gap-2 text-center">
            {[
              ['Planned', s.plannedQty, 'text-slate-800'],
              ['Produced', s.producedQty, 'text-indigo-600'],
              ['Accepted', s.acceptedQty, 'text-emerald-600'],
              ['Rework', s.reworkQty, 'text-amber-600'],
              ['Remaining', s.remainingQty, 'text-rose-600']
            ].map(([label, value, cls]) => (
              <div key={label} className="bg-slate-50 rounded p-1.5">
                <div className="text-[10px] text-slate-500">{label}</div>
                <div className={`text-sm font-bold ${cls}`}>{qty(value)}</div>
              </div>
            ))}
          </div>
          <div className="mt-2">
            <div className="flex justify-between text-[10px] text-slate-500 mb-0.5">
              <span>Production progress</span>
              <b className="text-slate-700">{s.progressPct}%</b>
            </div>
            <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
              <div className="h-full rounded-full bg-indigo-500 transition-all" style={{ width: `${s.progressPct}%` }} />
            </div>
          </div>
        </div>

        {/* Planned time vs actual time */}
        <div>
          <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
            <span>Planned time <b className="text-slate-800">{dur(s.plannedMin)}</b></span>
            <span>Actual time <b className="text-slate-800">{dur(s.actualMin)}</b></span>
            <span className={overTime ? 'text-rose-600' : 'text-emerald-600'}>
              {s.varianceMin === 0 ? 'On plan' : overTime ? `+${dur(s.varianceMin)} over` : `${dur(-s.varianceMin)} under`}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
            <div className={`h-full rounded-full ${overTime ? 'bg-rose-400' : 'bg-emerald-500'}`} style={{ width: `${timePct}%` }} />
          </div>
        </div>

        {/* Setups */}
        {showSetup && (
          <div className="overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-100">
                  <th className="py-1 pr-2 font-medium">Setup</th>
                  <th className="py-1 pr-2 font-medium">Machine</th>
                  <th className="py-1 pr-2 font-medium">Status</th>
                  <th className="py-1 pr-2 font-medium text-right">Produced</th>
                  <th className="py-1 pr-2 font-medium text-right">Planned</th>
                  <th className="py-1 font-medium text-right">Actual</th>
                </tr>
              </thead>
              <tbody>
                {data.setups.map((x) => (
                  <tr key={x.jobId} className="border-b border-slate-50">
                    <td className="py-1 pr-2">{x.isUrgent ? '⚡ ' : ''}{x.setupNo ? `S${x.setupNo}` : 'Main'}</td>
                    <td className="py-1 pr-2">{x.machine || '—'}</td>
                    <td className="py-1 pr-2"><Badge status={x.status} /></td>
                    <td className="py-1 pr-2 text-right">{qty(x.producedQty)}/{qty(x.qty)}</td>
                    <td className="py-1 pr-2 text-right">{dur(x.plannedMin)}</td>
                    <td className="py-1 text-right">{dur(x.actualMin)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Shift-wise history */}
        <div>
          <div className="text-[11px] font-semibold text-slate-700 mb-1">Shift-wise production history</div>
          {data.history.length === 0 ? (
            <div className="text-[11px] text-slate-400">No shift entry saved yet on the Production Scheduling page.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-100">
                    <th className="py-1 pr-2 font-medium">Shift</th>
                    <th className="py-1 pr-2 font-medium">Machine</th>
                    <th className="py-1 pr-2 font-medium">Operator</th>
                    <th className="py-1 pr-2 font-medium">Start</th>
                    <th className="py-1 pr-2 font-medium">End</th>
                    <th className="py-1 pr-2 font-medium text-right">Produced</th>
                    <th className="py-1 pr-2 font-medium text-right">Accepted</th>
                    <th className="py-1 pr-2 font-medium text-right">Rework</th>
                    <th className="py-1 pr-2 font-medium">Remarks</th>
                    <th className="py-1 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.history.map((h) => (
                    <tr key={h.key} className="border-b border-slate-50 align-top">
                      <td className="py-1 pr-2 whitespace-nowrap">{h.shift || '—'}{showSetup && h.setupNo ? ` · S${h.setupNo}` : ''}</td>
                      <td className="py-1 pr-2 whitespace-nowrap">{h.machine || '—'}</td>
                      <td className="py-1 pr-2 whitespace-nowrap">{h.operator || 'Unassigned'}</td>
                      <td className="py-1 pr-2 whitespace-nowrap">{when(h.startAt)}</td>
                      <td className="py-1 pr-2 whitespace-nowrap">{when(h.endAt)}</td>
                      <td className="py-1 pr-2 text-right">{qty(h.producedQty)}</td>
                      <td className="py-1 pr-2 text-right text-slate-400" title="Shift entries do not store accepted quantity; see the job card total above">{qty(h.acceptedQty)}</td>
                      <td className="py-1 pr-2 text-right text-slate-400" title="Shift entries do not store rework quantity; see the job card total above">{qty(h.reworkQty)}</td>
                      <td className="py-1 pr-2">
                        {h.remarks || ''}
                        {h.downtimeMin > 0 && <span className="text-amber-700"> downtime {h.downtimeMin}m{h.downtimeReason ? ` (${h.downtimeReason})` : ''}</span>}
                      </td>
                      <td className="py-1"><Badge status={h.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default JobCardProductionPanel;
