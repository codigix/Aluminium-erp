import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown, ChevronUp, Search, Pencil,
  CalendarClock, ChevronLeft, ChevronRight, Clock, Gauge, AlertTriangle, CheckCircle2, Plus, Trash2,
  ArrowUp, ArrowDown, Truck, Wrench, Users, BarChart3, Timer, Activity, Play, Check, X, RefreshCw, Sun, Moon, ClipboardList, Settings, Download
} from 'lucide-react';
import ProductionPerformance from './ProductionPerformance';
import { openDailyReport } from './productionDailyReport';

const API_BASE = import.meta.env.VITE_API_BASE_URL || (import.meta.env.PROD ? '/api' : 'http://localhost:5000');

const OUTSOURCE_STAGES = ['Challan Created', 'Sent to Vendor', 'In Process', 'Received', 'QC Done'];

const API_TIMEOUT_MS = 20000;

const api = async (path, options = {}) => {
  const token = localStorage.getItem('authToken');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${API_BASE}/production-scheduling${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-ERP-Request': 'true',
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`The server did not answer within ${API_TIMEOUT_MS / 1000} seconds (${path || '/'}).`);
    throw new Error(`Cannot reach the server at ${API_BASE}. Is the backend running?`);
  } finally {
    clearTimeout(timer);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message || data.error || `Request failed (${response.status})`);
  return data;
};

/* ------------------------------------------------------------------ */
/* Time helpers (minutes counted from 00:00 of the base date = today) */
/* ------------------------------------------------------------------ */
const DAY = 1440;
const MIN_DAY_IDX = -30; // oldest day that can be opened (finished jobs of the last 30 days are loaded)
const toMin = (t) => {
  if (!t) return 0;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + (m || 0);
};
const hhmm = (abs) => {
  const m = ((abs % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};
// 12-hour clock for display (8:00 AM, 5:20 PM). Saved values and inputs keep using hhmm (24-hour).
const hm12 = (abs) => {
  const m = ((abs % DAY) + DAY) % DAY;
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};
const t12 = (t) => hm12(toMin(t)); // 'HH:MM' text -> 12-hour text
const dt12 = (s) => (s ? `${s.slice(5, 10)} ${t12(s.slice(11, 16))}` : ''); // 'YYYY-MM-DD HH:MM' -> 'MM-DD 8:00 AM'
const fmtDur = (min) => {
  const v = Math.round(min);
  if (v < 60) return `${v}m`;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
};
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (isoDate, n) => {
  const d = new Date(`${isoDate}T00:00:00`);
  d.setDate(d.getDate() + n);
  return d;
};
const dateLabel = (isoDate, n, long = true) =>
  addDays(isoDate, n).toLocaleDateString('en-GB', long ? { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' } : { weekday: 'short', day: '2-digit', month: 'short' });
const dayDiff = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);
const stamp = (abs) => (abs >= DAY ? `D${Math.floor(abs / DAY) + 1} ${hm12(abs)}` : hm12(abs));
const hourLabel = (t) => {
  const h = Math.floor(t / 60) % 24;
  return `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
};

// Shifts may cross midnight (e.g. 20:00 -> 08:00)
const shEnd = (s) => {
  const a = toMin(s.start);
  const e = toMin(s.end);
  return e <= a ? e + DAY : e;
};
// Machines run 24 hours: shift breaks are not used, so a shift is working time from start to end.
// (Break columns on prod_shifts are ignored; they are cleared when a shift is saved.)
const shBreak = () => null;
const shWork = (s) => {
  const b = shBreak(s);
  return shEnd(s) - toMin(s.start) - (b ? b[1] - b[0] : 0);
};

/* ------------------------------------------------------------------ */
/* Scheduling engine                                                  */
/* ------------------------------------------------------------------ */
const absOf = (baseDate, dt) => {
  const [date, time] = dt.split(' ');
  return dayDiff(baseDate, date) * DAY + toMin(time);
};

const buildIntervals = (shifts, blocks, days = 40) => {
  const out = [];
  for (let d = 0; d < days; d += 1) {
    const base = d * DAY;
    shifts.forEach((sh) => {
      const s = toMin(sh.start);
      const e = shEnd(sh);
      const b = shBreak(sh);
      if (b) {
        if (b[0] > s) out.push([base + s, base + b[0]]);
        if (e > b[1]) out.push([base + b[1], base + e]);
      } else {
        out.push([base + s, base + e]);
      }
    });
  }
  out.sort((a, b) => a[0] - b[0]);
  let res = out;
  blocks.forEach(([bs, be]) => {
    const next = [];
    res.forEach(([s, e]) => {
      if (be <= s || bs >= e) next.push([s, e]);
      else {
        if (bs > s) next.push([s, bs]);
        if (be < e) next.push([be, e]);
      }
    });
    res = next;
  });
  return res;
};

// Scheduled (planned) downtime blocks both lanes; a breakdown only affects the actual lane.
const machineIntervals = (shifts, downtimes, machineId, mode, baseDate) => {
  const blocks = downtimes
    .filter((d) => d.machineId === machineId && (mode === 'actual' || d.planned))
    .map((d) => [absOf(baseDate, d.startAt), absOf(baseDate, d.endAt)]);
  return buildIntervals(shifts, blocks);
};

const place = (from, dur, intervals) => {
  const segs = [];
  let rem = dur;
  for (let i = 0; i < intervals.length && rem > 0; i += 1) {
    const [s, e] = intervals[i];
    const t = Math.max(from, s);
    if (t >= e) continue;
    const used = Math.min(rem, e - t);
    segs.push({ s: t, e: t + used });
    rem -= used;
  }
  const start = segs.length ? segs[0].s : from;
  const end = segs.length ? segs[segs.length - 1].e : from;
  return { segs, start, end };
};

const workMinBetween = (a, b, intervals) =>
  intervals.reduce((sum, [s, e]) => sum + Math.max(Math.min(e, b) - Math.max(s, a), 0), 0);

const plannedMinOf = (j) => Number(j.setupMin || 0) + Number(j.qty || 0) * Number(j.cycleMin || 0);

/*
 * Machine-by-machine scheduler. Jobs run one after another in queue order.
 *  - A job on HOLD (or resumed after a hold) is split in two: the part it already ran (workedMin, starting at
 *    workedFrom) and the rest, which runs after the jobs queued in front of it (e.g. an urgent job).
 *  - An urgent job never starts before its fixedStart.
 * `nowAbs` keeps a job that is still on hold from being planned in the past.
 * The Plan lane ignores holds: it is only the original plan.
 */
const runSchedule = (jobs, machines, shifts, downtimes, mode, baseDate, nowAbs = 0) => {
  const result = {};
  machines.forEach((m) => {
    const intervals = machineIntervals(shifts, downtimes, m.id, mode, baseDate);
    let cur = 0;
    // a job held for an urgent job continues right after that urgent job (even when it was put inside a past time)
    let urgentBefore = false;
    jobs
      .filter((j) => j.machineId === m.id)
      .forEach((j) => {
        const holdNow = j.status === 'HOLD' && !urgentBefore ? nowAbs : 0;
        if (j.isUrgent && j.status !== 'DONE') urgentBefore = true;
        // Finished job with its real start/end saved in the database: draw it from those times (not recalculated).
        // The jobs after it start once it has finished.
        if (mode === 'actual' && j.status === 'DONE' && j.actualStart && j.actualEnd) {
          const s = absOf(baseDate, j.actualStart);
          const e = absOf(baseDate, j.actualEnd);
          result[j.id] = { segs: [{ s, e }], start: s, end: e, dur: j.actualMin != null ? Number(j.actualMin) : e - s, workedN: 0 };
          cur = Math.max(cur, e);
          return;
        }
        const total = mode === 'actual' && j.actualMin != null ? Number(j.actualMin) : plannedMinOf(j);
        const worked = mode === 'actual' && j.workedFrom ? Math.min(Number(j.workedMin || 0), total) : 0;
        if (worked > 0) {
          const first = place(absOf(baseDate, j.workedFrom), worked, intervals);
          const from = Math.max(cur, first.end, holdNow, j.resumeAfter || 0);
          const rest = total - worked > 0 ? place(from, total - worked, intervals) : { segs: [], end: first.end };
          const end = rest.segs.length ? rest.end : first.end;
          result[j.id] = { segs: [...first.segs, ...rest.segs], start: first.start, end, dur: total, workedN: first.segs.length };
          cur = end;
        } else {
          const notBefore = j.fixedStart ? absOf(baseDate, j.fixedStart) : 0;
          const from = Math.max(cur, notBefore, holdNow);
          const r = place(from, total, intervals);
          result[j.id] = { ...r, dur: total, workedN: 0 };
          cur = r.end;
        }
      });
  });
  return result;
};

// Plan of a job that was given its own start time (not an urgent job): it starts at that time and runs its
// planned minutes in the machine's working time — the time the user assigned is the plan, whatever was queued
// on the machine when it was saved. null when the job has no assigned start.
const planFromFixed = (j, shifts, downtimes, baseDate) => {
  if (!j || j.isUrgent || !j.fixedStart) return null;
  const from = absOf(baseDate, j.fixedStart);
  if (!Number.isFinite(from)) return null;
  const total = plannedMinOf(j);
  const r = place(from, total, machineIntervals(shifts, downtimes, j.machineId, 'plan', baseDate));
  return r.segs.length ? { start: r.start, end: r.end, segs: r.segs, dur: total } : null;
};

/* ------------------------------------------------------------------ */
/* Small UI bits                                                      */
/* ------------------------------------------------------------------ */
// Plan bar shades: Setup 1 lightest ... Setup 4 darkest, then they repeat
const PLAN_SHADES = [
  { bg: '#bfdbfe', border: '#2563eb', text: '#1e3a8a' },
  { bg: '#93c5fd', border: '#1d4ed8', text: '#172554' },
  { bg: '#60a5fa', border: '#1e40af', text: '#0b1f5c' },
  { bg: '#2563eb', border: '#1e3a8a', text: '#ffffff' }
];
// Timeline colours (fixed): main colour + light tint for the dashed "expected" bars
const TL = {
  plan: '#3b82f6', planBg: '#bfdbfe', planText: '#1e3a8a',
  done: '#16a34a', doneBg: '#dcfce7',
  hold: '#ca8a04', holdBg: '#fef9c3',
  urgent: '#ea580c', urgentBg: '#ffedd5',
  late: '#dc2626', lateBg: '#fee2e2'
};
const STATUS_LABEL = { PENDING: 'Pending', RUNNING: 'Running', HOLD: 'On hold', DONE: 'Done' };
const STATUS_STYLE = {
  PENDING: 'bg-slate-100 text-slate-600 border-slate-200',
  RUNNING: 'bg-blue-50 text-blue-700 border-blue-200',
  HOLD: 'bg-amber-50 text-amber-700 border-amber-300',
  DONE: 'bg-emerald-50 text-emerald-700 border-emerald-200'
};
const inputCls = 'h-8 px-2 text-xs border border-slate-200 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400 disabled:bg-slate-50 disabled:text-slate-400';
const btnPrimary = 'h-8 px-3 text-xs rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-40 flex items-center justify-center gap-1';
const btnGhost = 'h-8 px-2.5 text-xs rounded-md border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 flex items-center justify-center gap-1';

// Minutes box: type 0–59 (saved when you leave the box or press Enter); arrow keys step by 1
// (also the typed hour of Time12, with min 1 / max 12)
const MinuteInput = ({ value, onChange, live = false, min = 0, max = 59, title = 'Minutes (00–59)', className = 'w-11 text-center' }) => {
  const [draft, setDraft] = useState(null);
  // below the minimum (hour empty or 0) = not a value: the old one stays
  const apply = (v) => { if (Number(v) >= min) onChange(Math.min(Number(v), max)); };
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    apply(draft);
  };
  const span = max - min + 1;
  const step = (d) => onChange(((Number(value) - min + d + span) % span) + min);
  return (
    <input
      type="text"
      inputMode="numeric"
      maxLength={2}
      title={title}
      className={`${inputCls} ${className}`}
      value={draft ?? String(value).padStart(2, '0')}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const v = e.target.value.replace(/\D/g, '').slice(0, 2);
        // live: once both digits are typed the value is used at once (no need to click outside)
        if (live && v !== '') {
          // every digit counts at once ("5" = 05); a second digit finishes the entry
          apply(v);
          setDraft(v.length === 2 ? null : v);
        } else setDraft(v);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setDraft(null); step(1); }
        if (e.key === 'ArrowDown') { e.preventDefault(); setDraft(null); step(-1); }
      }}
    />
  );
};

// 12-hour time picker (hour, minute, AM/PM): value and onChange use 'HH:MM' (24-hour) like a time input
// typeHour: the hour can be typed too; its arrow still opens the list
const Time12 = ({ value, onChange, className = '', live = false, typeHour = false }) => {
  const [h = '08', m = '00'] = String(value || '08:00').split(':');
  const h24 = Number(h) || 0;
  const pm = h24 >= 12;
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const emit = (nh12, nm, npm) => {
    const hh = (Number(nh12) % 12) + (npm ? 12 : 0);
    onChange(`${String(hh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`);
  };
  const sel = `${inputCls} px-1`;
  const hourList = (cls) => (
    <select className={cls} aria-label="Hour" value={h12} onChange={(e) => emit(e.target.value, m, pm)}>
      {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{String(n).padStart(2, '0')}</option>)}
    </select>
  );
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      {typeHour ? (
        <span className="relative inline-flex items-center">
          <MinuteInput value={h12} live={live} min={1} max={12} title="Hour (1–12): type it or pick from the list" className="w-14 pl-2 pr-5" onChange={(nh) => emit(nh, m, pm)} />
          <ChevronDown size={12} className="absolute right-1.5 text-slate-500 pointer-events-none" />
          {hourList('absolute right-0 inset-y-0 w-5 opacity-0 cursor-pointer')}
        </span>
      ) : hourList(sel)}
      <span className="text-slate-400">:</span>
      {/* minutes: type them (00–59) instead of a long 60-item list */}
      <MinuteInput value={m} live={live} onChange={(nm) => emit(h12, nm, pm)} />
      <select className={sel} value={pm ? 'PM' : 'AM'} onChange={(e) => emit(h12, m, e.target.value === 'PM')}>
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </span>
  );
};

// Date + 12-hour time: value and onChange use 'YYYY-MM-DDTHH:MM' like a datetime-local input
const DateTime12 = ({ value, onChange, live = false, typeHour = false }) => {
  const [d = '', t = '08:00'] = String(value || '').split('T');
  return (
    <span className="flex items-center gap-1.5 flex-wrap">
      <input type="date" className={inputCls} value={d} onChange={(e) => e.target.value && onChange(`${e.target.value}T${t || '08:00'}`)} />
      <Time12 value={t} live={live} typeHour={typeHour} onChange={(nt) => d && onChange(`${d}T${nt}`)} />
    </span>
  );
};

// Searchable dropdown: click, type to filter, arrows + Enter or click to pick.
// options: [{ value, label, group? }]; onChange gets the picked value as a string.
// listMax: tallest the open list may be (px); longer lists scroll inside it
const SearchSelect = ({ value, onChange, options, placeholder = 'Select…', disabled = false, className = '', small = false, listMax = 340 }) => {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState(null);
  const btnRef = useRef(null);
  const boxRef = useRef(null);
  const activeRef = useRef(null);
  const current = options.find((o) => String(o.value) === String(value ?? ''));
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? options.filter((o) => `${o.label} ${o.group || ''}`.toLowerCase().includes(t)) : options;
  }, [options, q]);

  const openList = () => {
    if (disabled || !btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < 280 && r.top > below;
    setPos({ left: r.left, width: Math.max(r.width, 240), top: up ? undefined : r.bottom + 2, bottom: up ? window.innerHeight - r.top + 2 : undefined, maxH: Math.max(Math.min(160, listMax), Math.min(listMax, (up ? r.top : below) - 16)) });
    setQ('');
    const idx = options.findIndex((o) => String(o.value) === String(value ?? ''));
    setHi(Math.max(idx, 0));
    setOpen(true);
  };
  const pick = (o) => {
    if (!o || o.disabled) return; // disabled options (e.g. a busy operator) cannot be chosen
    setOpen(false);
    onChange(String(o.value));
  };

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (boxRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onScroll = (e) => {
      if (boxRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);
  useEffect(() => {
    if (open && activeRef.current) activeRef.current.scrollIntoView({ block: 'nearest' });
  }, [hi, open, q]);

  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(h + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(h - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(filtered[hi]); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
  };

  let lastGroup = null;
  return (
    <>
      {/* The field itself is the search box: click it and type */}
      <div
        ref={btnRef}
        className={`${small ? 'h-7 text-[11px]' : 'h-8 text-xs'} flex items-center gap-1.5 w-full px-2 border rounded-md focus-within:ring-2 focus-within:ring-indigo-200 ${open ? 'border-indigo-400 bg-white' : 'border-slate-200 bg-white'} ${disabled ? 'bg-slate-50 opacity-70' : 'cursor-text'} ${className}`}
      >
        <Search size={12} className="shrink-0 text-slate-400" />
        <input
          type="text"
          autoComplete="off"
          disabled={disabled}
          value={open ? q : current ? current.label : ''}
          placeholder={open ? (current ? current.label : 'Type to search…') : placeholder}
          onFocus={() => { if (!open) openList(); }}
          onClick={() => { if (!open) openList(); }}
          onChange={(e) => { if (!open) openList(); setQ(e.target.value); setHi(0); }}
          onKeyDown={(e) => {
            if (!open && (e.key === 'ArrowDown' || e.key === 'Enter')) { e.preventDefault(); openList(); return; }
            if (!open && e.key.length === 1 && !e.ctrlKey && !e.metaKey) openList(); // typing starts a fresh search
            if (e.key === 'Tab') { setOpen(false); return; }
            if (open) onKey(e);
          }}
          className="flex-1 min-w-0 h-full bg-transparent focus:outline-none truncate placeholder:text-slate-400 disabled:cursor-not-allowed"
        />
        {open && <span className="shrink-0 text-[10px] text-slate-400">{filtered.length}</span>}
        <ChevronDown size={12} className={`shrink-0 text-slate-400 cursor-pointer ${open ? 'rotate-180' : ''}`} onClick={() => !disabled && (open ? setOpen(false) : openList())} />
      </div>
      {open && pos && createPortal(
        <div
          ref={boxRef}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={{ position: 'fixed', left: pos.left, width: pos.width, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxH, zIndex: 9999 }}
          className="flex flex-col bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden text-xs"
        >
          {/* flex-1 + min-h-0: the list scrolls inside the box (it was cut off by the box height) */}
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
            {!filtered.length && <div className="px-3 py-3 text-slate-400">No match</div>}
            {filtered.map((o, i) => {
              const header = o.group && o.group !== lastGroup ? <div key={`g${o.group}`} className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400 bg-slate-50">{o.group}</div> : null;
              lastGroup = o.group || null;
              const isSel = String(o.value) === String(value ?? '');
              return (
                <React.Fragment key={`${o.value}-${i}`}>
                  {header}
                  <div
                    ref={i === hi ? activeRef : null}
                    onMouseEnter={() => setHi(i)}
                    onClick={() => pick(o)}
                    title={o.disabled ? 'Not available' : undefined}
                    className={`px-2 py-1.5 ${o.disabled ? 'cursor-not-allowed text-slate-400 bg-slate-50 line-through decoration-slate-300' : `cursor-pointer ${i === hi ? 'bg-indigo-50' : ''} ${isSel ? 'text-indigo-700 font-medium' : 'text-slate-700'}`}`}
                  >
                    {o.label}
                  </div>
                </React.Fragment>
              );
            })}
          </div>
        </div>,
        document.body
      )}
    </>
  );
};

// Grey pulsing placeholder used inside tables / lists while data is loading
const Skel = ({ className = '', style }) => <div className={`animate-pulse rounded bg-slate-200/80 ${className}`} style={style} />;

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

const Section = ({ title, hint, right, children, className = '' }) => (
  <div className={`bg-white border border-slate-200 rounded-xl ${className}`}>
    <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-100">
      <div className="text-sm font-medium text-slate-800">{title} {hint && <span className="text-xs font-normal text-slate-400">— {hint}</span>}</div>
      {right}
    </div>
    <div className="p-4">{children}</div>
  </div>
);

/* ------------------------------------------------------------------ */
/* Page                                                               */
/* ------------------------------------------------------------------ */
const ProductionScheduling = () => {
  const baseDate = useMemo(() => iso(new Date()), []);
  const [board, setBoard] = useState({ machines: [], operators: [], shifts: [], jobs: [], downtimes: [], downtimeReasons: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState(null);
  const [dayIdx, setDayIdx] = useState(0);
  const [tab, setTab] = useState('shifts');
  const [view, setView] = useState('day');
  const [shiftId, setShiftId] = useState(null);
  const [setupRows, setSetupRows] = useState([]);
  const [setupsError, setSetupsError] = useState('');
  const [showMore, setShowMore] = useState(false);
  const [planOpen, setPlanOpen] = useState(false); // "+ Plan job" pop-up on the Day plan
  const [presetMachineId, setPresetMachineId] = useState(null); // machine chosen from a machine row's "+ Plan"
  // Set by "Hold & add urgent job": { heldId, machineId, holdDt, worked, workedFrom, alreadyHeld, label }
  const [urgentCtx, setUrgentCtx] = useState(null);
  const [machineFilter, setMachineFilter] = useState('ALL');
  const [selectedId, setSelectedId] = useState(null);
  const [workOrders, setWorkOrders] = useState([]);
  const [asmId, setAsmId] = useState(''); // assembly (or single part) chosen in the first field of the job form
  const [setups, setSetups] = useState([]);
  // the production plan (Plan 1, Plan 2 … of Configure Work Order) picked in "Plan a job"; null = none / not used
  const [planLot, setPlanLot] = useState(null);
  const [job, setJob] = useState({ woId: '', setup: '', qty: 1, machineId: '', operatorId: '', vendor: '', dueDate: '' });
  const [dt, setDt] = useState({ machineId: '', date: baseDate, start: '10:00', end: '10:30', planned: true, reason: '' });
  const [finishAt, setFinishAt] = useState('');
  const [finishDown, setFinishDown] = useState(''); // downtime minutes entered in "Job finished?"
  const [finishReason, setFinishReason] = useState('');
  const [finishDownFrom, setFinishDownFrom] = useState(''); // optional downtime start ('YYYY-MM-DDTHH:MM')
  const [finishDownTo, setFinishDownTo] = useState(''); // optional downtime end
  const [shiftOpen, setShiftOpen] = useState(false);
  // "Now" button: ON = show the NOW line and limit on-screen entries to the current time; OFF = no now limit (times entered manually)
  const [nowOn, setNowOn] = useState(() => {
    try { return localStorage.getItem('productionScheduling.nowOn') !== '0'; } catch { return true; }
  });
  const toggleNow = () => setNowOn((v) => {
    const next = !v;
    try { localStorage.setItem('productionScheduling.nowOn', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  });
  const [kpiOpen, setKpiOpen] = useState(true); // summary cards shown / collapsed (display only)
  const [editJob, setEditJob] = useState(null); // small "edit planned job" box: { id, qty, machineId, operatorId }
  const [actualInput, setActualInput] = useState('');
  const [shiftDraft, setShiftDraft] = useState({});
  const [perfMachineId, setPerfMachineId] = useState(null); // machine whose shift-wise operator details are open

  const { machines, operators, shifts, downtimes } = board;
  const downtimeReasons = board.downtimeReasons || []; // reasons come from the database
  const shiftLogs = useMemo(() => board.shiftLogs || [], [board.shiftLogs]); // shift-by-shift entries of jobs that ran over several shifts
  const jobsAll = board.jobs;
  // A job whose shift was completed carries on from the END of that shift (the next shift), not in the same shift's leftover time
  // End of the shift window that contains this minute (0 when it is outside every shift)
  const shiftWindowOf = (abs) => {
    for (let d = Math.floor(abs / DAY) - 1; d <= Math.floor(abs / DAY); d += 1) {
      for (const s of shifts) {
        const ws = d * DAY + toMin(s.start);
        const we = d * DAY + shEnd(s);
        if (abs >= ws && abs < we) return { ws, we, shift: s };
      }
    }
    return null;
  };
  const shiftWindowEnd = (abs) => shiftWindowOf(abs)?.we || 0;
  const jobShiftOperators = board.jobShiftOperators || []; // operator chosen for a job in one particular shift
  const inHouse = useMemo(() => {
    const windowEnd = shiftWindowEnd;
    const resume = {};
    shiftLogs.forEach((l) => {
      // A shift saved with downtime: the lost minutes are made up right after the recorded end (same shift),
      // otherwise the job carries on from the end of the shift window (next shift)
      const e = l.downtimeMin > 0 ? absOf(baseDate, l.endAt) : windowEnd(absOf(baseDate, l.startAt));
      if (e > (resume[l.jobId] || 0)) resume[l.jobId] = e;
    });
    return jobsAll.filter((j) => j.executionType !== 'OUTSOURCE').map((j) => (resume[j.id] && j.status !== 'DONE' ? { ...j, resumeAfter: resume[j.id] } : j));
  }, [jobsAll, shiftLogs, shifts, baseDate]);
  const outsourced = useMemo(() => jobsAll.filter((j) => j.executionType === 'OUTSOURCE'), [jobsAll]);

  const say = (type, text) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 4000);
  };

  const load = useCallback(async () => {
    try {
      setBoard(await api('/'));
      setLoadError('');
    } catch (e) {
      setLoadError(e.message);
      say('error', e.message);
    } finally {
      setLoading(false);
    }
  }, []);
  const retryLoad = () => {
    setLoading(true);
    setLoadError('');
    load();
    api('/work-orders').then(setWorkOrders).catch(() => {});
  };

  useEffect(() => {
    const refresh = () => {
      if (document.hidden) return;
      load();
      api('/work-orders').then(setWorkOrders).catch(() => {});
    };
    refresh();
    document.addEventListener('visibilitychange', refresh); // back on this tab: show job card changes at once
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [load]);

  const run = async (fn, okText) => {
    try {
      await fn();
      await load();
      api('/work-orders').then(setWorkOrders).catch(() => {}); // keep the part statuses (planned / done) up to date
      if (okText) say('ok', okText);
    } catch (e) {
      say('error', e.message);
    }
  };

  /* ------------------------------ schedule ---------------------------- */
  // "Now" in schedule minutes (today = day 0); refreshed every minute so a job on hold is never planned in the past
  const [nowAbs, setNowAbs] = useState(() => {
    const d = new Date();
    return dayDiff(baseDate, iso(d)) * DAY + d.getHours() * 60 + d.getMinutes();
  });
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      setNowAbs(dayDiff(baseDate, iso(d)) * DAY + d.getHours() * 60 + d.getMinutes());
    };
    tick();
    const t = setInterval(tick, 60000);
    return () => clearInterval(t);
  }, [baseDate]);

  const plan = useMemo(() => runSchedule(inHouse, machines, shifts, downtimes, 'plan', baseDate), [inHouse, machines, shifts, downtimes, baseDate]);
  const actual = useMemo(() => runSchedule(inHouse, machines, shifts, downtimes, 'actual', baseDate, nowAbs), [inHouse, machines, shifts, downtimes, baseDate, nowAbs]);

  const viewStart = shifts.length ? Math.min(...shifts.map((s) => toMin(s.start))) : 480;
  const viewEnd = shifts.length ? Math.max(...shifts.map(shEnd)) : 1200;
  // The day plan and job list show one shift at a time (Shift A / Shift B buttons)
  const selShift = shifts.find((s) => s.id === shiftId) || shifts[0];
  // Previous / next shift: after the last shift of a day comes the first shift of the next day
  const prevShift = () => {
    const i = shifts.findIndex((s) => selShift && s.id === selShift.id);
    if (i > 0) setShiftId(shifts[i - 1].id);
    else if (dayIdx > MIN_DAY_IDX) {
      setDayIdx((d) => d - 1);
      setShiftId(shifts[shifts.length - 1].id);
    }
  };
  const nextShift = () => {
    const i = shifts.findIndex((s) => selShift && s.id === selShift.id);
    if (i >= 0 && i < shifts.length - 1) setShiftId(shifts[i + 1].id);
    else {
      setDayIdx((d) => d + 1);
      setShiftId(shifts[0].id);
    }
  };
  const gStart = selShift ? toMin(selShift.start) : viewStart;
  const gEnd = selShift ? shEnd(selShift) : viewEnd;
  const winS = dayIdx * DAY + gStart;
  const winE = dayIdx * DAY + gEnd;
  const span = Math.max(gEnd - gStart, 1);
  const pct = (abs) => ((Math.min(Math.max(abs, winS), winE) - winS) / span) * 100;
  const capacity = shifts.reduce((s, sh) => s + shWork(sh), 0);

  // Fixed colours by meaning (same on every job): planned = blue, completed/running = green, hold = yellow,
  // urgent = orange, late = red, downtime = grey. Dashed = expected, solid = actual.
  const colorOf = (j) => (j.isUrgent ? TL.urgent : j.status === 'HOLD' ? TL.hold : j.status === 'PENDING' ? TL.plan : TL.done);

  const opName = (id) => operators.find((o) => o.id === id)?.name || '';
  const machineName = (id) => machines.find((m) => m.id === id)?.name || '—';
  const shiftAt = (abs) => {
    const m = abs % DAY;
    return shifts.find((s) => (m >= toMin(s.start) && m < shEnd(s)) || (m + DAY >= toMin(s.start) && m + DAY < shEnd(s)));
  };
  const defaultOperatorId = (machineId, startAbs) => shiftAt(startAbs)?.operators?.[machineId] ?? null;
  const operatorOf = (j) => (j.status === 'DONE' && j.actualOperatorId) ? j.actualOperatorId : (j.operatorId ?? defaultOperatorId(j.machineId, plan[j.id]?.start ?? winS));
  // Operator of a job in ONE shift (the one containing minute `abs`): each shift has its own operator.
  //  - shift entry recorded for that shift -> the operator entered there
  //  - the shift where the job starts      -> the job's operator
  //  - any later shift                     -> that shift's own operator of the machine (changing shift A never changes shift B)
  const isStartShift = (r, abs) => {
    const first = r.a?.segs?.[0]?.s ?? r.p?.start;
    return first == null || shiftWindowEnd(first) === shiftWindowEnd(abs);
  };
  const segOperator = (r, abs) => {
    const win = shiftWindowOf(abs);
    const we = win?.we || 0;
    const log = shiftLogs.find((l) => l.jobId === r.id && shiftWindowEnd(absOf(baseDate, l.startAt)) === we);
    if (log && log.operatorId) return log.operatorId;
    const pick = win && jobShiftOperators.find((o) => o.jobId === r.id && absOf(baseDate, o.shiftStart) === win.ws);
    if (pick && pick.operatorId) return pick.operatorId;
    if (isStartShift(r, abs)) return operatorOf(r);
    return defaultOperatorId(r.machineId, abs);
  };
  // Operator of the job in the shift being viewed on the Day plan
  const viewOperatorOf = (r) => {
    const sg = (r.a?.segs || r.p?.segs || []).find((g) => g.e > winS && g.s < winE);
    return segOperator(r, sg ? Math.max(sg.s, winS) : winS);
  };

  const absToDt = (abs) => `${iso(addDays(baseDate, Math.floor(abs / DAY)))} ${hhmm(abs)}`;

  // The original plan never moves. Jobs saved before the plan time was stored use the plan WITHOUT urgent jobs
  // (so an urgent job pushed in front cannot change it); the page then saves that time once, permanently.
  const planBase = useMemo(
    () => runSchedule(inHouse.filter((j) => !j.isUrgent), machines, shifts, downtimes, 'plan', baseDate),
    [inHouse, machines, shifts, downtimes, baseDate]
  );
  const savedBaselines = useRef(new Set());
  useEffect(() => {
    const missing = inHouse.filter((j) => !(j.baselineStart && j.baselineEnd) && j.status !== 'DONE' && !savedBaselines.current.has(j.id));
    if (!missing.length) return;
    missing.forEach((j) => savedBaselines.current.add(j.id));
    (async () => {
      for (const j of missing) {
        const s = j.isUrgent ? plan[j.id] : planBase[j.id];
        if (!s) continue;
        try {
          await api(`/jobs/${j.id}`, { method: 'PUT', body: { baselineStart: absToDt(s.start), baselineEnd: absToDt(s.end) } });
        } catch (e) {
          /* the plan is still shown from the calculation; it will be saved on the next change */
        }
      }
      load();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inHouse, plan, planBase]);

  const rows = useMemo(
    () =>
      inHouse.map((j) => {
        // Plan = the baseline saved when the job was scheduled (never moves; it already starts at the assigned time);
        // a job without one is planned from its assigned start; older jobs use the live plan
        let p = (j.baselineStart && j.baselineEnd ? null : planFromFixed(j, shifts, downtimes, baseDate)) || (
          j.baselineStart && j.baselineEnd
            ? (() => {
                const s = absOf(baseDate, j.baselineStart);
                const e = absOf(baseDate, j.baselineEnd);
                return { start: s, end: e, segs: [{ s, e }], dur: e - s };
              })()
            : j.isUrgent
              ? plan[j.id]
              : planBase[j.id]);
        const a = actual[j.id];
        // Urgent jobs are planned interruptions: the plan shown for the other jobs on that machine includes them.
        //  - urgent jobs before the job push its plan later by their length
        //  - an urgent job inside the job's time splits its plan: original part, urgent job, rest of the job
        if (p && !j.isUrgent) {
          const ug = inHouse
            .filter((u) => u.isUrgent && u.machineId === j.machineId && actual[u.id])
            .map((u) => actual[u.id])
            .sort((x, y) => x.start - y.start);
          if (ug.length) {
            // urgent jobs that start at or before the (already pushed) start push it again: Setup 1 then Setup 2 of one urgent job
            let shift = 0;
            const counted = new Set();
            for (let moved = true; moved; ) {
              moved = false;
              ug.forEach((u) => {
                if (!counted.has(u) && u.start <= p.start + shift) {
                  counted.add(u);
                  shift += u.end - u.start;
                  moved = true;
                }
              });
            }
            const s0 = p.start + shift;
            let remaining = p.end - p.start;
            let cur = s0;
            const segs = [];
            ug.filter((u) => u.start > s0 && u.start < s0 + remaining + (u.end - u.start)).forEach((u) => {
              if (u.start <= cur || remaining <= 0) return;
              const part = Math.min(u.start - cur, remaining);
              segs.push({ s: cur, e: cur + part });
              remaining -= part;
              cur = u.end;
            });
            if (remaining > 0) segs.push({ s: cur, e: cur + remaining });
            if (shift || segs.length > 1) p = { start: s0, end: segs.length ? segs[segs.length - 1].e : s0, segs, dur: p.dur };
          }
        }
        const planned = plannedMinOf(j);
        return { ...j, planned, p, a, delay: a && p ? a.end - p.end : 0, shifted: a && p ? a.start - p.start : 0, actualDur: a ? a.dur : planned };
      }),
    [inHouse, plan, planBase, actual, baseDate, shifts, downtimes]
  );

  // One-time repair for jobs put on hold before the worked part was recorded (0 minutes worked):
  // the job ran from its planned start until the urgent job started, so save that as the worked part.
  const repairedHolds = useRef(new Set());
  useEffect(() => {
    const todo = inHouse.filter(
      (h) => h.status === 'HOLD' && !(Number(h.workedMin) > 0) && h.baselineStart && !repairedHolds.current.has(h.id)
    );
    if (!todo.length) return;
    todo.forEach((h) => repairedHolds.current.add(h.id));
    (async () => {
      let changed = false;
      for (const h of todo) {
        const hs = absOf(baseDate, h.baselineStart);
        const he = h.baselineEnd ? absOf(baseDate, h.baselineEnd) : Infinity;
        const u = inHouse
          .filter((x) => x.isUrgent && x.fixedStart && x.machineId === h.machineId && x.id > h.id)
          .map((x) => absOf(baseDate, x.fixedStart))
          .filter((t) => t > hs && t < he)
          .sort((a, b) => a - b)[0];
        if (u == null) continue;
        const worked = Math.round(workMinBetween(hs, u, machineIntervals(shifts, downtimes, h.machineId, 'actual', baseDate)));
        if (worked <= 0) continue;
        try {
          await api(`/jobs/${h.id}`, { method: 'PUT', body: { workedMin: worked, workedFrom: h.baselineStart } });
          changed = true;
        } catch (e) {
          /* leave it as it is */
        }
      }
      if (changed) load();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inHouse]);

  const overlap = (segs, s, e) => (segs || []).reduce((sum, sg) => sum + Math.max(Math.min(sg.e, e) - Math.max(sg.s, s), 0), 0);
  const dayRows = rows.filter((r) => r.p && r.a && (overlap(r.p.segs, winS, winE) > 0 || overlap(r.a.segs, winS, winE) > 0));
  const dayTotals = {
    planned: rows.reduce((s, r) => s + overlap(r.p?.segs, winS, winE), 0),
    actual: rows.reduce((s, r) => s + overlap(r.a?.segs, winS, winE), 0),
    jobs: dayRows.length,
    done: dayRows.filter((r) => r.status === 'DONE').length,
    delayed: dayRows.filter((r) => r.delay > 0).length,
    down: downtimes.reduce((s, d) => s + Math.max(Math.min(absOf(baseDate, d.endAt), winE) - Math.max(absOf(baseDate, d.startAt), winS), 0), 0)
  };
  const dayEff = dayTotals.actual ? Math.min((dayTotals.planned / dayTotals.actual) * 100, 999) : 100;

  const shownMachines = machineFilter === 'ALL' ? machines : machines.filter((m) => String(m.id) === String(machineFilter));

  // Daily Production Report (read-only): formats what the page already shows for the selected day; changes nothing.
  const downloadDailyReport = () => {
    try {
      const ds = dayIdx * DAY;
      const de = ds + DAY;
      const ids = new Set(shownMachines.map((m) => m.id));
      const dayJobs = rows
        .filter((r) => r.p && r.a && ids.has(r.machineId) && (overlap(r.p.segs, ds, de) > 0 || overlap(r.a.segs, ds, de) > 0))
        .sort((x, y) => x.p.start - y.p.start);
      const producedOf = (r) => (r.status === 'DONE' ? Number(r.qty) || 0 : shiftLogs.filter((l) => l.jobId === r.id).reduce((s, l) => s + (Number(l.actualQty) || 0), 0));
      const downIn = (d) => Math.max(Math.min(absOf(baseDate, d.endAt), de) - Math.max(absOf(baseDate, d.startAt), ds), 0);
      const machinesData = shownMachines
        .map((m) => {
          const mj = dayJobs.filter((r) => r.machineId === m.id);
          return {
            id: m.id,
            name: m.name,
            jobs: mj.length,
            done: mj.filter((r) => r.status === 'DONE').length,
            running: mj.filter((r) => r.status === 'RUNNING').length,
            held: mj.filter((r) => r.status === 'HOLD').length,
            planned: mj.reduce((s, r) => s + overlap(r.p.segs, ds, de), 0),
            actual: mj.reduce((s, r) => s + overlap(r.a.segs, ds, de), 0),
            down: downtimes.filter((d) => d.machineId === m.id).reduce((s, d) => s + downIn(d), 0),
            produced: mj.reduce((s, r) => s + producedOf(r), 0)
          };
        })
        .filter((m) => m.jobs > 0 || m.down > 0);
      const jobsData = dayJobs.map((r) => {
        const started = r.status === 'DONE' || ((r.status === 'RUNNING' || r.status === 'HOLD') && (r.a.segs[0]?.s ?? Infinity) <= nowAbs);
        return {
          partCode: r.partCode || r.part,
          woNumber: r.woNumber,
          operation: r.operation,
          machine: machineName(r.machineId),
          operator: opName(operatorOf(r)),
          planStart: hm12(r.p.start),
          planEnd: hm12(r.p.end),
          actStart: started ? hm12(r.a.segs[0]?.s ?? r.a.start) : null,
          actEnd: r.status === 'DONE' ? hm12(r.a.end) : null,
          produced: r.status === 'PENDING' ? null : producedOf(r),
          accepted: null, // accepted / rework come from quality entries, which are not recorded on this page
          rework: null,
          status: r.status,
          late: r.delay > 0
        };
      });
      const downData = downtimes
        .filter((d) => ids.has(d.machineId) && downIn(d) > 0)
        .map((d) => ({
          machine: machineName(d.machineId),
          from: hm12(Math.max(absOf(baseDate, d.startAt), ds)),
          to: hm12(Math.min(absOf(baseDate, d.endAt), de)),
          minutes: downIn(d),
          reason: d.planned ? `Scheduled${d.reason ? ` – ${d.reason}` : ''}` : d.reason
        }));
      const day = addDays(baseDate, dayIdx).toLocaleDateString('en-GB').replace(/\//g, '-');
      openDailyReport({
        dateLabel: `${day}${dayIdx === 0 ? ' (Today)' : ''}`,
        machineLabel: machineFilter === 'ALL' ? 'All Machines' : shownMachines[0]?.name || '',
        generatedLabel: `${new Date().toLocaleDateString('en-GB').replace(/\//g, '-')} ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`,
        machines: machinesData,
        jobs: jobsData,
        downtimes: downData
      });
    } catch (e) {
      say('error', e.message);
    }
  };
  // Who works this machine in the selected shift: the operators of its jobs, plus the shift's default operator
  const operatorsLabel = (machineId) => {
    const fromJobs = dayRows.filter((r) => r.machineId === machineId).map((r) => opName(viewOperatorOf(r)));
    const shiftDefault = opName(selShift?.operators?.[machineId]);
    const names = [...new Set([...fromJobs, shiftDefault].filter(Boolean))];
    return names.length ? names.join(', ') : 'No operator assigned';
  };

  /* ---------------------------- plan a job ---------------------------- */
  const selWo = workOrders.find((w) => String(w.id) === String(job.woId));
  // Assembly -> part: a work order with a parent is a part of that assembly; work orders without one are the assemblies / single parts
  const woIds = new Set(workOrders.map((w) => String(w.id)));
  const asmList = workOrders.filter((w) => !w.parentWoId || !woIds.has(String(w.parentWoId)));
  const partsOf = (asmId) => workOrders.filter((w) => w.parentWoId && String(w.parentWoId) === String(asmId));
  const selAsm = asmList.find((w) => String(w.id) === String(asmId));
  const asmParts = selAsm ? partsOf(selAsm.id) : [];
  const selSetup = setups.find((s) => s.name === job.setup);
  const isOutsource = selSetup?.outsource;
  const qtyN = Math.max(Number(job.qty) || 0, 0);

  const machineFreeAt = (machineId) => {
    // Finished (Done) jobs do not keep the machine busy. Unfinished jobs use their real expected times
    // (the same times the new job is placed after), so an old job from another day is not counted as today's.
    const mine = inHouse.filter((j) => j.machineId === machineId && j.status !== 'DONE' && actual[j.id]);
    return Math.max(viewStart, ...mine.map((j) => actual[j.id].end));
  };
  // Machines of this operation as set in Operation Master (e.g. Assembly Fitment -> only the Assembly Fitment workstation)
  const machinesFor = (s) => {
    if (!s || s.outsource) return [];
    const own = s.workstationIds?.length ? machines.filter((m) => s.workstationIds.includes(m.id)) : [];
    if (own.length) return own;
    const sameType = machines.filter((m) => m.type === s.type);
    return sameType.length ? sameType : machines;
  };
  const runsOn = (s, machineId) => machinesFor(s).some((m) => m.id === machineId);
  // Opened from a machine row's "+ Plan": that machine is selected and only its operations are offered
  const rowMachineId = urgentCtx ? null : presetMachineId;
  // Urgent job: the machine is fixed (the one whose running job is put on hold)
  const candidates = urgentCtx
    ? machines.filter((m) => m.id === urgentCtx.machineId)
    : machinesFor(selSetup);
  const bestId = candidates.length ? [...candidates].sort((a, b) => machineFreeAt(a.id) - machineFreeAt(b.id))[0].id : '';
  const jobMachineId = urgentCtx
    ? urgentCtx.machineId
    : candidates.some((m) => String(m.id) === String(job.machineId))
      ? Number(job.machineId)
      : presetMachineId && (!selSetup || candidates.some((m) => m.id === presetMachineId))
        ? presetMachineId
        : bestId;
  useEffect(() => {
    if (!planOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { setPlanOpen(false); setUrgentCtx(null); setPresetMachineId(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [planOpen]);
  // One operation can have several setups (Setup 1, Setup 2 ... Setup N), each with its own cycle time
  const rowsEff = useMemo(
    () =>
      setupRows.map((r, i) => ({
        name: `Setup ${r.no || i + 1}`,
        no: r.no || null,
        cycle: Number(r.cycle) || 0,
        setup: Number(r.setup) || 0,
        // Setup overtime (min): extra minutes typed on the form, added to this setup's time
        over: Number(r.over) || 0,
        qty: r.qty !== '' ? Number(r.qty) || 0 : qtyN,
        machineId: r.machineId ? Number(r.machineId) : jobMachineId || 0,
        // Start of this setup (Setup 2, 3 ...): typed; empty = right after the previous one
        startAt: i > 0 ? r.startAt || '' : '',
        planEnd: r.endAt || ''
      })),
    [setupRows, qtyN, jobMachineId]
  );
  // Start time chosen on the form (empty = automatic: as soon as the machine is free). Urgent job: the hold time.
  const startFixed = job.startAt ? job.startAt.replace('T', ' ') : urgentCtx ? urgentCtx.holdDt : null;
  const rowFixed = (r) => (r.startAt ? r.startAt.replace('T', ' ') : startFixed);
  // The running job stops exactly when the urgent job starts: what it ran until then is kept,
  // and the rest runs after the urgent job (1. original part  2. urgent job  3. original resumes)
  const heldPatch = useMemo(() => {
    if (!urgentCtx || urgentCtx.alreadyHeld) return null;
    const h = rows.find((r) => r.id === urgentCtx.heldId);
    if (!h || !h.a) return { worked: urgentCtx.worked, workedFrom: urgentCtx.workedFrom };
    const at = startFixed ? absOf(baseDate, startFixed) : nowAbs;
    const holdAbs = Math.min(Math.max(at, h.a.start), h.a.end);
    const worked = Math.round(workMinBetween(h.a.start, holdAbs, machineIntervals(shifts, downtimes, h.machineId, 'actual', baseDate)));
    return { worked, workedFrom: worked > 0 ? absToDt(h.a.start) : null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urgentCtx, rows, startFixed, nowAbs, shifts, downtimes, baseDate]);
  const toInputDt = (abs) => `${iso(addDays(baseDate, Math.floor(abs / DAY)))}T${hhmm(abs)}`;
  const dtLabel = (abs) =>
    `${addDays(baseDate, Math.floor(abs / DAY)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}, ${hm12(abs)}`;
  const durHM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.round(min % 60)).padStart(2, '0')}`;

  // Preview = what will really happen (expected times). For an urgent job the running job is put on hold first
  // and the urgent job goes in front of it.
  const previewRun = useMemo(() => {
    if (!selSetup || isOutsource || !rowsEff.length || rowsEff.some((r) => !r.machineId)) return { previews: [], res: null };
    const tmps = rowsEff.map((r, i) => ({
      id: -(i + 1),
      machineId: r.machineId,
      qty: r.qty,
      setupMin: r.setup + r.over,
      cycleMin: r.cycle,
      actualMin: null,
      isUrgent: !!urgentCtx,
      fixedStart: rowFixed(r)
    }));
    let list;
    if (urgentCtx) {
      list = [];
      inHouse.forEach((j) => {
        if (j.id === urgentCtx.heldId) {
          list.push(...tmps);
          list.push({ ...j, status: 'HOLD', workedMin: heldPatch ? heldPatch.worked : urgentCtx.worked, workedFrom: heldPatch ? heldPatch.workedFrom : urgentCtx.workedFrom });
        } else list.push(j);
      });
    } else list = [...inHouse, ...tmps];
    const res = runSchedule(list, machines, shifts, downtimes, 'actual', baseDate, nowAbs);
    return { previews: tmps.map((t) => res[t.id]), res };
  }, [selSetup, isOutsource, rowsEff, inHouse, machines, shifts, downtimes, baseDate, nowAbs, urgentCtx, startFixed, heldPatch]);
  const jobPreviews = previewRun.previews;
  // Jobs that the urgent job pushes later
  const urgentImpact =
    urgentCtx && previewRun.res
      ? rows
          .filter((r) => r.status !== 'DONE' && r.machineId === urgentCtx.machineId && r.a && previewRun.res[r.id])
          .map((r) => ({ r, after: previewRun.res[r.id], push: previewRun.res[r.id].end - r.a.end }))
          .filter((x) => x.push > 0)
      : [];
  const rowOperatorId = (i) => (job.operatorId !== '' ? Number(job.operatorId) : jobPreviews[i] ? defaultOperatorId(rowsEff[i].machineId, jobPreviews[i].start) : null);
  const jobOperatorId = rowOperatorId(0);
  const jobTotalAll = rowsEff.reduce((s, r) => s + r.setup + r.over + r.qty * r.cycle, 0);

  // How busy an operator already is: unfinished jobs assigned to them (directly or as the shift default)
  const operatorLoad = (opId, excludeIds = []) => {
    const mine = rows.filter((r) => r.status !== 'DONE' && r.a && !excludeIds.includes(r.id) && operatorOf(r) === opId);
    return {
      jobs: mine,
      mins: mine.reduce((s, r) => s + r.actualDur, 0),
      until: mine.length ? Math.max(...mine.map((r) => r.a.end)) : null
    };
  };
  const clashesWith = (load, winStart, winEnd) =>
    winStart != null && load.jobs.filter((r) => r.a.start < winEnd && r.a.end > winStart);
  const operatorOptionLabel = (o, winStart, winEnd, excludeIds = []) => {
    const ld = operatorLoad(o.id, excludeIds);
    if (!ld.jobs.length) return `${o.name} — free`;
    const clash = clashesWith(ld, winStart, winEnd);
    return `${o.name} — busy ${fmtDur(ld.mins)}, till ${stamp(ld.until)}${clash && clash.length ? ' ⚠ clash' : ''}`;
  };
  const newJobWindow = jobPreviews.length ? [jobPreviews[0].start, jobPreviews[jobPreviews.length - 1].end] : [null, null];
  // An operator cannot work two jobs at the same time: jobs of theirs that overlap the given time window
  const operatorClash = (opId, winStart, winEnd, excludeIds = []) =>
    opId == null || opId === '' || winStart == null ? [] : clashesWith(operatorLoad(Number(opId), excludeIds), winStart, winEnd) || [];
  const clashText = (list) => list.map((r) => `${machineName(r.machineId)} ${hm12(r.a.start)}–${hm12(r.a.end)}`).join(', ');
  // New job: the held job (urgent case) is paused by this job, so it does not count against its own operator
  const planExclude = urgentCtx ? [urgentCtx.heldId] : [];
  const planClashes = rowsEff.map((_, i) => ({ opId: rowOperatorId(i), list: operatorClash(rowOperatorId(i), jobPreviews[i]?.start, jobPreviews[i]?.end, planExclude) }));
  const planBlocked = planClashes.find((c) => c.list.length > 0) || null;
  const setRow = (i, patch) => setSetupRows((prev) => prev.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  // A changed start moves the setups after it: they go back to Auto (start when the previous one ends)
  const setRowStart = (i, startAt) => {
    if (i === 0) setJob((prev) => ({ ...prev, startAt }));
    setSetupRows((prev) => prev.map((x, k) => (k === i ? { ...x, startAt } : k > i ? { ...x, startAt: '' } : x)));
  };
  const addSetupRow = () => setSetupRows((prev) => [...prev, { cycle: prev.length ? prev[prev.length - 1].cycle : '', setup: 0, qty: '', machineId: '' }]);
  const removeSetupRow = (i) => setSetupRows((prev) => prev.filter((_, k) => k !== i));
  const pickOperation = (name) => {
    const s = setups.find((x) => x.name === name);
    // default quantity = what is still left to plan for this operation on the work order
    const balance = s && selWo ? Math.max(selWo.qty - (s.plannedQty || 0), 0) : 0;
    // Start is automatic (today, as soon as the machine is free); the production plan's date is only filled by "Use plan start"
    setJob({ ...job, setup: name, machineId: '', operatorId: '', qty: balance > 0 ? balance : selWo ? selWo.qty : job.qty, startAt: '' });
    // Setups saved on the production plan ("VMC", "VMC · Setup 2", ...) fill Setup 1, Setup 2 ... automatically
    // (only when the plain operation is picked; a single "… · Setup N" picked directly stays one row, as before)
    const re = /\s*·\s*Setup\s+(\d+)\s*$/i;
    const siblings = s && !s.outsource && !re.test(name)
      ? setups
          .filter((x) => x !== s && !x.outsource && re.test(x.name) && x.name.replace(re, '').trim().toLowerCase() === name.trim().toLowerCase() && !(x.plannedQty > 0))
          .map((x) => ({ x, no: Number(x.name.match(re)[1]) }))
          .sort((a, b) => a.no - b.no)
      : [];
    // Setup 1 (the operation itself) is left out when it is already fully planned and only later setups remain
    const baseDone = !!s && siblings.length > 0 && !!selWo && (s.plannedQty || 0) >= selWo.qty;
    const sibRows = siblings.map(({ x, no }) => ({ cycle: x.cycleMin, setup: x.setupMin, qty: '', machineId: '', no, endAt: x.endAt || '' }));
    setSetupRows(
      s && !s.outsource
        ? [
            ...(baseDone ? [] : [{ cycle: s.cycleMin, setup: s.setupMin, qty: '', machineId: '', endAt: s.endAt || '' }]),
            ...sibRows
          ]
        : []
    );
    // an operation planned as Plan 1, Plan 2 … in Configure Work Order: the next plan not scheduled yet is picked
    if (s && !s.outsource && (s.plans || []).length > 1) {
      const list = planStatusList(s);
      applyPlan(s, list.find((p) => !p.scheduled) || list[0]);
    } else {
      setPlanLot(null);
    }
  };
  // The plans of an operation with their qty and whether they are already scheduled. Jobs do not store the plan,
  // so the plans count as scheduled in order: Plan 1 first, then Plan 2 … as far as the qty already scheduled goes.
  const planStatusList = (s) => {
    const done = s.plannedQty || 0;
    let cum = 0;
    return (s.plans || []).map((p) => {
      const q = p.qty > 0 ? p.qty : selWo ? selWo.qty : 0;
      const from = cum;
      cum += q;
      return { ...p, q, scheduled: cum <= done + 1e-9, partly: cum > done && from < done };
    });
  };
  // "2 Setup / operation" value: an operation name, or "<operation>#plan<N>" for one of its production plans
  const pickOperationOrPlan = (v) => {
    const m = String(v || '').match(/^(.*)#plan(\d+)$/);
    if (!m) { pickOperation(v); return; }
    const s = setups.find((x) => x.name === m[1]);
    pickOperation(m[1]);
    const p = s && planStatusList(s).find((x) => String(x.lot) === m[2]);
    if (p) applyPlan(s, p);
  };
  // Load one plan: its qty and its own setups (net / setup time) into the job
  const applyPlan = (s, p) => {
    if (!p) return;
    setPlanLot(p.lot);
    setJob((prev) => ({ ...prev, setup: s.name, machineId: '', operatorId: '', qty: p.q, startAt: '' }));
    setSetupRows(p.setups.map((x) => ({ cycle: x.cycleMin, setup: x.setupMin, qty: '', machineId: '', endAt: x.endAt || '' })));
  };
  // Setup / operation list: one entry per operation — its "… · Setup 2, 3 ..." are planned together with it
  const SETUP_NAME_RE = /\s*·\s*Setup\s+(\d+)\s*$/i;
  const setupGroupOf = (s) => {
    if (!SETUP_NAME_RE.test(s.name)) return setups.filter((x) => x === s || (SETUP_NAME_RE.test(x.name) && x.name.replace(SETUP_NAME_RE, '').trim().toLowerCase() === s.name.trim().toLowerCase()));
    return [s];
  };
  const isGroupedSetup = (s) => SETUP_NAME_RE.test(s.name) && setups.some((x) => !SETUP_NAME_RE.test(x.name) && x.name.trim().toLowerCase() === s.name.replace(SETUP_NAME_RE, '').trim().toLowerCase());

  // First field: choose the assembly. With sub-parts, the Part field appears next; a single part is selected straight away.
  const pickAssembly = (id) => {
    setAsmId(id);
    if (id && !partsOf(id).length) pickWorkOrder(id);
    else pickWorkOrder('');
  };

  const pickWorkOrder = async (id) => {
    const wo = workOrders.find((w) => String(w.id) === String(id));
    setJob({ ...job, woId: id, setup: '', machineId: '', operatorId: '', qty: wo ? wo.qty : 1 });
    setPlanLot(null);
    setSetupRows([]);
    setSetups([]);
    if (wo) {
      try {
        setSetupsError(''); setSetups(await api(`/work-orders/${wo.id}/setups`));
      } catch (e) {
        setSetupsError(e.message); say('error', e.message);
      }
    }
  };
  const clearPlanForm = () => {
    setJob({ woId: '', setup: '', qty: 1, machineId: '', operatorId: '', vendor: '', dueDate: '' });
    setAsmId('');
    setSetupRows([]);
    setSetups([]);
    setPlanLot(null);
    setSetupsError('');
  };
  const planJob = () => {
    if (!isOutsource && planBlocked) {
      say('error', `${opName(planBlocked.opId)} is busy at this time (${clashText(planBlocked.list)}). Choose another operator.`);
      return Promise.resolve();
    }
    return planJobNow();
  };
  const planJobNow = () =>
    run(async () => {
      const base = { workOrderId: selWo.id, part: selWo.part, partName: selWo.name };
      if (isOutsource) {
        await api('/jobs', {
          method: 'POST',
          body: { ...base, operation: selSetup.name, executionType: 'OUTSOURCE', machineId: null, operatorId: null, setupMin: 0, cycleMin: 0, qty: qtyN, vendor: job.vendor, dueDate: job.dueDate || iso(addDays(baseDate, dayIdx + 3)) }
        });
      } else {
        // urgent job: first put the running job on hold (it keeps the time it already ran)
        if (urgentCtx && !urgentCtx.alreadyHeld) {
          await api(`/jobs/${urgentCtx.heldId}`, { method: 'PUT', body: { status: 'HOLD', workedMin: heldPatch.worked, workedFrom: heldPatch.workedFrom } });
        }
        // Plan of each setup: Setup 1 (or a setup with its own typed start) starts at its assigned time; a setup
        // without its own start follows the previous setup's plan end on the same machine (they never overlap)
        const planTimes = [];
        rowsEff.forEach((r, i) => {
          if (urgentCtx) { planTimes.push(jobPreviews[i] || null); return; }
          const own = i === 0 || !!r.startAt;
          const prev = i > 0 && rowsEff[i - 1].machineId === r.machineId ? planTimes[i - 1] : null;
          // an "Auto" setup on another machine: as shown in the form (when that machine is free)
          if (!own && !prev) { planTimes.push(jobPreviews[i] || null); return; }
          // a setup's own start is used, but never before the previous setup's plan ends on the same machine (no overlap)
          const from = own && !(prev && i > 0 && absOf(baseDate, rowFixed(r)) < prev.end) ? rowFixed(r) : absToDt(prev.end);
          planTimes.push(planFromFixed({ machineId: r.machineId, qty: r.qty, setupMin: r.setup + r.over, cycleMin: r.cycle, fixedStart: from }, shifts, downtimes, baseDate) || jobPreviews[i] || null);
        });
        // one job per setup, created in order so they run one after another
        for (let i = 0; i < rowsEff.length; i += 1) {
          const r = rowsEff[i];
          await api('/jobs', {
            method: 'POST',
            body: {
              ...base,
              operation: rowsEff.length > 1 || r.no ? `${selSetup.name} · ${r.name}` : selSetup.name,
              executionType: 'IN_HOUSE',
              machineId: r.machineId,
              operatorId: rowOperatorId(i),
              setupMin: r.setup + r.over,
              cycleMin: r.cycle,
              qty: r.qty,
              // Plan = how it looked when scheduled (never moves afterwards); a job given its own start time
              // is planned from that time
              ...(() => {
                const pv = planTimes[i];
                return { baselineStart: pv ? absToDt(pv.start) : null, baselineEnd: pv ? absToDt(pv.end) : null };
              })(),
              fixedStart: rowFixed(r),
              ...(urgentCtx ? { isUrgent: true, beforeJobId: urgentCtx.heldId } : {})
            }
          });
        }
      }
      clearPlanForm();
      setPlanOpen(false);
      setPresetMachineId(null);
      setUrgentCtx(null);
      if (isOutsource) {
        setShowMore(true);
        setTab('outsource');
      } else {
        setView('day');
      }
    }, isOutsource ? 'Sent to vendor list' : urgentCtx ? 'Urgent job added — the running job is on hold and continues after it' : rowsEff.length > 1 ? `${rowsEff.length} setups added to schedule` : 'Job added to schedule');

  /* ----------------------------- job actions -------------------------- */
  // Reset clears every in-house job of the machine(s), finished ones too, so the plan starts empty
  const queueJobs = (jobsAll || []).filter((j) => String(j.executionType || 'IN_HOUSE').toUpperCase() !== 'OUTSOURCE' && (machineFilter === 'ALL' || String(j.machineId) === String(machineFilter)));
  const queueCount = queueJobs.length;
  const resetQueue = () => {
    const where = machineFilter === 'ALL' ? 'all machines' : machineName(Number(machineFilter));
    if (!window.confirm(`Delete ALL ${queueCount} job(s) of ${where}, finished jobs included?\nTheir shift records are deleted too. This cannot be undone.`)) return;
    setSelectedId(null);
    run(() => api('/jobs/reset-queue', { method: 'POST', body: { machineId: machineFilter === 'ALL' ? null : Number(machineFilter) } }), 'Queue reset');
  };
  const sel = rows.find((r) => r.id === selectedId);
  const removeDowntime = (d) => {
    const label = `${d.planned ? 'Scheduled downtime' : 'Breakdown'} on ${machineName(d.machineId)}, ${d.startAt} → ${d.endAt.slice(11)} (${d.reason})`;
    if (!window.confirm(`Remove this ${label}?`)) return;
    run(() => api(`/downtime/${d.id}`, { method: 'DELETE' }), 'Downtime removed');
  };
  const closeJob = () => {
    setSelectedId(null);
    setFinishAt('');
    setFinishDown('');
    setFinishDownFrom('');
    setFinishDownTo('');
    setFinishReason('');
    setShiftOpen(false);
    setActualInput('');
    setSf({});
  };
  useEffect(() => {
    if (!selectedId) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') closeJob();
      if (e.key === 'Escape') setPlanOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);
  const patchJob = (id, body, okText, shiftExtra = {}, after = null) =>
    run(async () => {
      // a job already recorded shift by shift: the remaining (last) shift is saved with its operator before it closes
      const rowA = actual[id];
      if (body.status === 'DONE' && body.actualEnd && rowA && shiftLogs.some((l) => l.jobId === id)) {
        const job0 = inHouse.find((x) => x.id === id);
        const restStart = rowA.workedN ? rowA.segs[rowA.workedN]?.s ?? rowA.start : rowA.start;
        const endAbs = absOf(baseDate, body.actualEnd);
        // downtime entered in "Job finished?" is not worked time
        const rest = Math.max(Math.round(workMinBetween(restStart, endAbs, machineIntervals(shifts, downtimes, job0.machineId, 'actual', baseDate))) - (shiftExtra.downtimeMin || 0), 0);
        if (rest > 0 && endAbs > restStart) {
          await api(`/jobs/${id}/shift-log`, {
            method: 'POST',
            body: { finish: true, minutes: rest, operatorId: body.actualOperatorId || null, shiftId: shiftAt(restStart)?.id || null, startAt: absToDt(restStart), endAt: body.actualEnd, ...shiftExtra }
          });
        }
      }
      await api(`/jobs/${id}`, { method: 'PUT', body });
      if (after) await after();
      // when an urgent job is finished, the jobs it put on hold start again
      const done = inHouse.find((x) => x.id === id);
      // (but only when no other setup of an urgent job is still waiting on that machine: Setup 2 must run first)
      const urgentLeft = done && inHouse.some((x) => x.id !== id && x.isUrgent && x.machineId === done.machineId && x.status !== 'DONE');
      if (done && done.isUrgent && body.status === 'DONE' && !urgentLeft) {
        for (const h of inHouse.filter((x) => x.machineId === done.machineId && x.status === 'HOLD')) {
          await api(`/jobs/${h.id}`, { method: 'PUT', body: { status: 'RUNNING' } });
        }
      }
    }, okText);

  /* ------------------------- hold / urgent job ------------------------ */
  // How long the job already ran and when it is put on hold (now, but inside the job's own time)
  const holdInfo = (r) => {
    const holdAbs = Math.min(Math.max(nowAbs, r.a.start), r.a.end);
    const intervals = machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate);
    const worked = Math.round(workMinBetween(r.a.start, holdAbs, intervals));
    return { holdAbs, worked, workedFrom: worked > 0 ? absToDt(r.a.start) : null };
  };
  const alreadyPaused = (r) => Number(r.workedMin || 0) > 0 && r.status !== 'HOLD';
  const holdJob = (r) => {
    if (alreadyPaused(r)) {
      say('error', 'This job was already paused once. Finish it, or enter its actual time.');
      return;
    }
    const h = holdInfo(r);
    patchJob(r.id, { status: 'HOLD', workedMin: h.worked, workedFrom: h.workedFrom }, `${r.operation} is on hold (ran ${fmtDur(h.worked)})`);
  };
  const resumeJob = (r) => patchJob(r.id, { status: 'RUNNING' }, `${r.operation} resumed`);
  const holdAndAddUrgent = (r) => {
    if (alreadyPaused(r)) {
      say('error', 'This job was already paused once. Finish it, or enter its actual time.');
      return;
    }
    const held = r.status === 'HOLD';
    // now is inside the job's time: hold it now. Otherwise (job time already passed / still ahead) the urgent job
    // starts at the job's start, and the Start time on the form can be set to any time inside the job.
    const nowInside = nowAbs >= r.a.start && nowAbs < r.a.end;
    const h = held
      ? { holdAbs: Math.max(nowAbs, r.a.segs[0]?.s ?? nowAbs), worked: Number(r.workedMin || 0), workedFrom: r.workedFrom }
      : nowInside
        ? holdInfo(r)
        : { holdAbs: r.a.start, worked: 0, workedFrom: null };
    setUrgentCtx({
      heldId: r.id,
      machineId: r.machineId,
      holdDt: absToDt(held ? Math.max(h.holdAbs, nowAbs) : h.holdAbs),
      worked: h.worked,
      workedFrom: h.workedFrom,
      alreadyHeld: held,
      label: `${r.part} ${r.operation}`
    });
    closeJob();
    clearPlanForm();
    setPresetMachineId(r.machineId);
    setPlanOpen(true);
  };
  // Machine of a "+ Plan" pop-up (clicked row, or changed in 4): an operation that does not run on it is cleared
  const pickRowMachine = (machineId) => {
    const keep = !selSetup || runsOn(selSetup, machineId);
    setPresetMachineId(machineId);
    setJob((prev) => ({ ...prev, machineId: '', operatorId: '', ...(keep ? {} : { setup: '', startAt: '' }) }));
    if (!keep) {
      setSetupRows([]);
      setPlanLot(null);
    }
  };
  const openPlan = (machineId = null) => {
    setUrgentCtx(null);
    clearPlanForm(); // always opens blank, also after a pop-up closed without saving
    setPresetMachineId(machineId);
    setPlanOpen(true);
  };
  const closePlan = () => {
    setPlanOpen(false);
    setUrgentCtx(null);
    setPresetMachineId(null);
  };
  const moveJob = (id, direction) => run(() => api(`/jobs/${id}/move`, { method: 'POST', body: { direction } }));
  // Edit a planned job: the same fields as the Plan a job form (quantity, operator, machine, time per piece, setup, start time).
  // The work order and the operation stay as planned.
  const openEdit = (r) => {
    setEditJob({
      id: r.id,
      qty: String(r.qty),
      cycle: String(r.cycleMin),
      machineId: String(r.machineId ?? ''),
      operatorId: String(r.operatorId ?? ''),
      startAt: r.fixedStart ? r.fixedStart.replace(' ', 'T') : '',
      // setup time of the operation (work order / production plan) and the setup overtime on top of it;
      // until they are loaded the job's saved setup time is shown as is
      baseSetup: null,
      over: '',
      planEnd: '',
      extra: [] // setups added in this form: [{ cycle }] — each becomes a new job after this one
    });
    // split the saved setup time into the operation's setup time + setup overtime (as in the Plan a job form)
    if (!r.workOrderId) return;
    api(`/work-orders/${r.workOrderId}/setups`).then((list) => {
      const re = /\s*·\s*Setup\s+(\d+)\s*$/i;
      const opName = String(r.operation || '');
      const base = opName.replace(re, '').trim().toLowerCase();
      const no = Number((opName.match(re) || [])[1]) || 1;
      const s = (list || []).find((x) => {
        const n = String(x.name || '');
        return n.replace(re, '').trim().toLowerCase() === base && (Number((n.match(re) || [])[1]) || 1) === no;
      });
      if (!s) return;
      const baseSetup = Number(s.setupMin) || 0;
      const saved = Number(r.setupMin) || 0;
      setEditJob((prev) => (prev && prev.id === r.id
        ? { ...prev, baseSetup: Math.min(baseSetup, saved), over: saved > baseSetup ? String(Math.round((saved - baseSetup) * 100) / 100) : '', planEnd: s.endAt || '' }
        : prev));
    }).catch(() => {});
  };
  // Setup numbering of an operation: "Milling · Setup 2" -> base "Milling", number 2. A job without a number is Setup 1.
  const setupInfo = (er) => {
    const baseOp = String(er.operation || '').split(' · ')[0];
    const noOf = (j) => Number((String(j.operation || '').match(/Setup (\d+)\s*$/) || [])[1]) || 1;
    const sibs = inHouse.filter((j) => j.workOrderId === er.workOrderId && String(j.operation || '').split(' · ')[0] === baseOp);
    return { baseOp, myNo: noOf(er), nextNo: Math.max(1, ...sibs.map(noOf)) + 1, numbered: /Setup \d+\s*$/.test(String(er.operation || '')) };
  };
  // What the schedule would look like with the edited values (used by the form preview and when saving)
  const editRun = (er) => {
    const startFix = editJob.startAt ? editJob.startAt.replace('T', ' ') : null;
    // setup time = the operation's setup time + setup overtime typed here (the saved setup time until those are loaded)
    const setupMin = editJob.baseSetup != null ? editJob.baseSetup + (Number(editJob.over) || 0) : Number(er.setupMin) || 0;
    const edited = { ...er, qty: Number(editJob.qty) || 0, cycleMin: Number(editJob.cycle) || 0, setupMin, machineId: Number(editJob.machineId) || er.machineId, fixedStart: startFix };
    // new setups run one after another at the end of the machine queue, like in the Plan a job form
    const tmps = editJob.extra.map((x, i) => ({ id: -(i + 1), machineId: edited.machineId, qty: edited.qty, setupMin: er.setupMin || 0, cycleMin: Number(x.cycle) || 0, actualMin: null, isUrgent: false, fixedStart: null }));
    const list = [...inHouse.map((j) => (j.id === er.id ? edited : j)), ...tmps];
    const res = runSchedule(list, machines, shifts, downtimes, 'actual', baseDate, nowAbs);
    const live = res[er.id];
    const previews = tmps.map((t) => res[t.id]);
    // a job given its own start time is planned from that time; otherwise from the machine queue
    // (only when the start was changed in this form: a later setup carries Setup 1's start without owning it)
    const planned = (startFix && startFix !== (er.fixedStart || null) ? planFromFixed(edited, shifts, downtimes, baseDate) : null)
      || runSchedule(er.isUrgent ? list : list.filter((j) => !j.isUrgent), machines, shifts, downtimes, 'plan', baseDate)[er.id];
    return { edited, startFix, live, planned, previews, tmps };
  };
  const saveEdit = () => {
    const er = rows.find((x) => x.id === editJob.id);
    if (!er) { setEditJob(null); return; }
    if (!(Number(editJob.qty) > 0)) { say('error', 'Quantity must be greater than zero'); return; }
    if (editJob.extra.some((x) => !(Number(x.cycle) > 0))) { say('error', 'Enter the time per piece for every new setup'); return; }
    const { edited, startFix, live, planned, previews } = editRun(er);
    const opId = editJob.operatorId ? Number(editJob.operatorId) : null;
    const lastEnd = previews.length ? previews[previews.length - 1]?.end : live?.end;
    if (opId && live) {
      const clash = operatorClash(opId, live.start, lastEnd ?? live.end, [er.id]);
      if (clash.length) { say('error', `${opName(opId)} is busy at this time (${clashText(clash)}). Choose another operator.`); return; }
    }
    const info = setupInfo(er);
    run(async () => {
      await api(`/jobs/${er.id}`, {
        method: 'PUT',
        body: {
          qty: edited.qty,
          cycleMin: edited.cycleMin,
          setupMin: edited.setupMin,
          machineId: edited.machineId,
          operatorId: opId,
          fixedStart: startFix,
          // adding setups: this job becomes "Setup 1" when it had no number yet
          ...(editJob.extra.length && !info.numbered ? { operation: `${info.baseOp} · Setup ${info.myNo}` } : {}),
          // the plan is the edited plan from now on; saved without a change to qty, time per piece, machine
          // or start: the saved plan is kept as it is
          ...(planned && !(
            edited.qty === Number(er.qty) && edited.cycleMin === Number(er.cycleMin) && edited.setupMin === Number(er.setupMin) && edited.machineId === er.machineId
            && (startFix || null) === (er.fixedStart || null) && er.baselineStart && er.baselineEnd
          ) ? { baselineStart: absToDt(planned.start), baselineEnd: absToDt(planned.end) } : {})
        }
      });
      for (let i = 0; i < editJob.extra.length; i += 1) {
        await api('/jobs', {
          method: 'POST',
          body: {
            workOrderId: er.workOrderId,
            part: er.part,
            partName: er.partName,
            operation: `${info.baseOp} · Setup ${info.nextNo + i}`,
            executionType: 'IN_HOUSE',
            machineId: edited.machineId,
            operatorId: opId,
            setupMin: er.setupMin || 0,
            cycleMin: Number(editJob.extra[i].cycle) || 0,
            qty: edited.qty,
            baselineStart: previews[i] ? absToDt(previews[i].start) : null,
            baselineEnd: previews[i] ? absToDt(previews[i].end) : null
          }
        });
      }
    }, editJob.extra.length ? `Planned job updated, ${editJob.extra.length} setup${editJob.extra.length > 1 ? 's' : ''} added` : 'Planned job updated');
    setEditJob(null);
  };
  const removeJob = (id) => {
    const u = rows.find((x) => x.id === id);
    // Removing an urgent job: the job(s) it put on hold go back exactly to how they were before
    const gapOf = (h) => (h.a && h.a.workedN && h.a.segs.length > h.a.workedN ? [h.a.segs[h.a.workedN - 1].e, h.a.segs[h.a.workedN].s] : null);
    const restore =
      u && u.isUrgent
        ? rows.filter((h) => {
            if (h.id === id || h.machineId !== u.machineId) return false;
            if (h.status === 'HOLD') return true;
            const g = gapOf(h);
            return g && u.a && u.a.start < g[1] && u.a.end > g[0];
          })
        : [];
    const msg = restore.length
      ? `Remove this urgent job?\n\n${restore.map((h) => h.operation).join(', ')} will go back to its previous time.`
      : 'Remove this job from the schedule?\n\nThis deletes the whole job, its PLAN as well.\nTo remove only the actual / recorded work and keep the plan, use "Clear actual (keep plan)" instead.';
    if (!window.confirm(msg)) return;
    if (selectedId === id) setSelectedId(null);
    run(
      async () => {
        await api(`/jobs/${id}`, { method: 'DELETE' });
        for (const h of restore) {
          await api(`/jobs/${h.id}`, {
            method: 'PUT',
            body: { status: Number(h.workedMin || 0) > 0 ? 'RUNNING' : 'PENDING', workedMin: 0, workedFrom: null }
          });
        }
      },
      restore.length ? 'Urgent job removed — the held job is back to its previous time' : 'Job removed'
    );
  };
  // What is saved with a finished job: real start, real end and the operator who ran it
  const doneFields = (r, endAbs) => ({
    actualStart: absToDt(r.a.start),
    // Done pressed while the job is still expected to run: it finished now, not at its future expected end
    actualEnd: absToDt(endAbs ?? (nowAbs > r.a.start && nowAbs < r.a.end ? nowAbs : r.a.end)),
    actualOperatorId: operatorOf(r) || null
  });
  // The job's work inside the shift being viewed (Day plan window): what "Complete this shift" would save
  // Now ON: only up to the current time. Now OFF: the whole shift (times are entered manually)
  const shiftPart = (r) => {
    const we = nowOn ? Math.min(winE, nowAbs) : winE;
    const segs = (r.a.segs || []).filter((g) => Math.min(g.e, we) > Math.max(g.s, winS));
    if (!segs.length || we <= winS) return null;
    const s = Math.max(segs[0].s, winS);
    const e = Math.min(segs[segs.length - 1].e, we);
    const mins = Math.round(workMinBetween(s, e, machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate)));
    return mins > 0 ? { s, e, mins } : null;
  };
  // Edits the user made in the "Complete this shift" form; every other field is auto-filled from the schedule
  const [sf, setSf] = useState({});
  const setF = (patch) => setSf((p) => ({ ...p, ...patch }));
  const trimNum = (n) => String(Number(Number(n).toFixed(2)));
  // Values of the shift-wise completion form (auto-filled, each one can be edited)
  const shiftForm = (r) => {
    const part = shiftPart(r);
    if (!part) return null;
    const startDt = sf.start ?? toInputDt(part.s);
    const endDt = sf.end ?? toInputDt(part.e);
    const sAbs = absOf(baseDate, startDt.replace('T', ' '));
    const eAbs = absOf(baseDate, endDt.replace('T', ' '));
    const mins = eAbs > sAbs ? Math.round(workMinBetween(sAbs, eAbs, machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate))) : 0;
    // whole pieces: the share of the job quantity for the worked time, rounded (1.95 → 2)
    const plannedQty = r.planned > 0 ? Math.round(r.qty * Math.min(mins / r.planned, 1)) : 0;
    // Downtime typed here (machine stopped, not already on the downtime board) is taken off the worked time,
    // so the job's remaining time — and its completion — moves later by the same amount
    // It can also be entered as "from → to": the minutes are then the length between the two times
    const dtRange = !!(sf.dtFrom || sf.dtTo);
    // shown by default: the shift's start and end (only what is changed counts as downtime)
    const typedDt = Math.max(Math.round(Number(sf.downtime) || 0), 0);
    const dtFromAbs = sf.dtFrom ? absOf(baseDate, sf.dtFrom.replace('T', ' ')) : sAbs;
    const dtToAbs = sf.dtTo ? absOf(baseDate, sf.dtTo.replace('T', ' ')) : !dtRange && typedDt > 0 ? dtFromAbs + typedDt : eAbs;
    const downtimeN = dtRange ? Math.max(Math.round(dtToAbs - dtFromAbs), 0) : Math.max(Math.round(Number(sf.downtime) || 0), 0);
    const workMins = Math.max(mins - downtimeN, 0);
    return {
      startDt, endDt, sAbs, eAbs, mins, workMins, downtimeN, dtRange, dtFromAbs,
      // the downtime must happen inside the shift that is being recorded
      dtOutside: dtRange && downtimeN > 0 && (dtFromAbs < sAbs || dtFromAbs + downtimeN > eAbs),
      dtFromDt: toInputDt(dtFromAbs), dtToDt: toInputDt(dtToAbs),
      dtOpen: !!sf.dtOpen || dtRange || Number(sf.downtime) > 0,
      operatorId: sf.op !== undefined ? sf.op : String(viewOperatorOf(r) ?? ''),
      plannedQty: sf.plannedQty ?? trimNum(plannedQty),
      actualQty: sf.actualQty ?? trimNum(plannedQty),
      downtime: sf.downtime ?? '',
      extra: sf.extra ?? '0',
      reason: sf.reason ?? '',
      remarks: sf.remarks ?? ''
    };
  };
  // Save only this shift of a multi-shift job for its operator; the job stays Running for the next shift
  const completeShift = (r) => {
    const f = shiftForm(r);
    if (!f) return;
    if (f.eAbs <= f.sAbs || f.mins <= 0) { say('error', 'Shift end must be after its start and include working time'); return; }
    if (f.workMins <= 0) { say('error', 'Downtime cannot be as long as the whole shift time'); return; }
    if (f.dtOutside) { say('error', `Downtime must be inside the shift (${stamp(f.sAbs)} → ${stamp(f.eAbs)})`); return; }
    run(async () => {
      // downtime entered with its own from–to is also put on the machine at that time (grey block on the timeline)
      if (f.dtRange && f.downtimeN > 0) {
        await api('/downtime', { method: 'POST', body: { machineId: r.machineId, startAt: absToDt(f.dtFromAbs), endAt: absToDt(f.dtFromAbs + f.downtimeN), reason: f.reason || '', planned: false } });
      }
      await api(`/jobs/${r.id}/shift-log`, {
        method: 'POST',
        body: {
          minutes: f.workMins,
          downtimeMin: f.downtimeN,
          downtimeReason: f.downtimeN > 0 ? f.reason : '',
          operatorId: f.operatorId ? Number(f.operatorId) : null,
          shiftId: shiftAt(f.sAbs)?.id || selShift?.id || null,
          startAt: f.startDt.replace('T', ' '),
          endAt: f.endDt.replace('T', ' '),
          note: f.remarks
        }
      });
      closeJob();
    }, `${selShift?.name || 'Shift'} recorded — the job continues in the next shift`);
  };
  // Finish a job at a given end date-time ('YYYY-MM-DDTHH:MM'); returns true when saved
  // "Job finished?" end time: the expected end, moved later by the downtime entered (10 min of work + 10 min downtime = 20 min)
  // Downtime can be entered as minutes, or as "from → to" (then the minutes are the length between them)
  const finishRange = finishDownFrom || finishDownTo;
  // shown by default: the job's planned start and end (only what is changed counts as downtime)
  const finishTypedN = Math.max(Math.round(Number(finishDown) || 0), 0);
  const finishFromAbs = finishDownFrom ? absOf(baseDate, finishDownFrom.replace('T', ' ')) : sel && sel.a ? sel.a.start : 0;
  const finishToAbs = finishDownTo ? absOf(baseDate, finishDownTo.replace('T', ' ')) : !finishRange && finishTypedN > 0 ? finishFromAbs + finishTypedN : sel && sel.a ? sel.a.end : 0;
  const finishDownN = finishRange ? Math.max(Math.round(finishToAbs - finishFromAbs), 0) : Math.max(Math.round(Number(finishDown) || 0), 0);
  const finishEndDt = (r) =>
    finishAt || toInputDt(finishDownN > 0 ? place(r.a.end, finishDownN, machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate)).end : r.a.end);
  const completeAt = (r, dt) => {
    if (!dt) return false;
    const endAbs = absOf(baseDate, dt.replace('T', ' '));
    if (endAbs <= r.a.start) {
      say('error', `End time must be after the start (${stamp(r.a.start)})`);
      return false;
    }
    // a job that was on hold only counts the time after it restarted, plus what it ran before
    const restStart = r.a.workedN ? r.a.segs[r.a.workedN]?.s ?? r.a.start : r.a.start;
    const wall = Number(r.workedMin || 0) + workMinBetween(restStart, endAbs, machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate));
    // downtime entered here is time the machine stood still: it is not worked time (same rule as "Complete this shift")
    const mins = Math.max(wall - finishDownN, 0);
    if (finishDownN > 0 && mins <= 0) {
      say('error', 'Downtime cannot be as long as the whole job time');
      return false;
    }
    patchJob(
      r.id,
      { actualMin: Math.round(mins), status: 'DONE', ...doneFields(r, endAbs) },
      'Job done — later jobs re-planned',
      finishDownN > 0 ? { downtimeMin: finishDownN, downtimeReason: finishReason } : {},
      // the downtime also becomes a breakdown block on the machine (grey hatched on the timeline, counted in Downtime)
      finishDownN > 0
        ? () => api('/downtime', { method: 'POST', body: { machineId: r.machineId, startAt: finishRange ? absToDt(finishFromAbs) : absToDt(endAbs - finishDownN), endAt: finishRange ? absToDt(finishFromAbs + finishDownN) : absToDt(endAbs), reason: finishReason || '', planned: false } })
        : null
    );
    setFinishAt('');
    setFinishDown('');
    setFinishDownFrom('');
    setFinishDownTo('');
    setFinishReason('');
    return true;
  };

  // Add a new downtime reason to the database list
  const addReason = () => {
    const name = (window.prompt('New downtime reason') || '').trim();
    if (!name) return;
    run(async () => { await api('/downtime-reasons', { method: 'POST', body: { reason: name } }); setDt((d) => ({ ...d, reason: name })); }, 'Reason added');
  };
  // Which machine / shift a downtime entry lands in (a night shift belongs to the day it starts: 2:38 AM on 03 Dec is
  // Shift B of 02 Dec)
  const downtimePlace = () => {
    const abs = absOf(baseDate, `${dt.date} ${dt.start}`);
    const w = shiftWindowOf(abs);
    if (!w) return null;
    const day = Math.floor(w.ws / DAY);
    return { day, shift: w.shift, text: `${w.shift.name} of ${dateLabel(baseDate, day)}` };
  };
  const addDowntime = () => {
    const startAt = `${dt.date} ${dt.start}`;
    const endDate = dt.end <= dt.start ? iso(addDays(dt.date, 1)) : dt.date;
    const machineId = Number(dt.machineId || machines[0]?.id);
    const place = downtimePlace();
    run(
      async () => {
        await api('/downtime', { method: 'POST', body: { machineId, startAt, endAt: `${endDate} ${dt.end}`, reason: dt.reason || downtimeReasons[0] || '', planned: dt.planned } });
        // open the Day plan on that shift so the saved downtime is visible straight away
        if (place && place.day >= MIN_DAY_IDX) {
          setDayIdx(place.day);
          setShiftId(place.shift.id);
        }
      },
      `Downtime saved on ${machineName(machineId)} — ${place ? place.text : startAt}, ${hm12(absOf(baseDate, startAt))}–${hm12(absOf(baseDate, `${endDate} ${dt.end}`))}`
    );
  };

  /* ------------------------------ Gantt ------------------------------ */
  const ticks = [];
  for (let h = Math.ceil(gStart / 60); h * 60 <= gEnd; h += 1) ticks.push(h * 60);

  // One fixed grid for the axis and every row, so the time scale always lines up with the bars
  const GANTT_COLS = { gridTemplateColumns: '220px minmax(0, 1fr)' };

  // lane 'plan': breakdowns are not drawn (they happen in real time: only the Actual lane shows them); scheduled downtime stays in both
  const trackBackground = (machineId, lane = 'actual') => (
    <>
      {ticks.map((t) => <div key={`g${t}`} className="absolute top-0 bottom-0 border-l border-slate-100" style={{ left: `${pct(dayIdx * DAY + t)}%` }} />)}
      {nowOn && nowAbs > winS && nowAbs < winE && <div className="absolute top-0 bottom-0 border-l-2 border-dashed border-red-500 z-10 pointer-events-none" style={{ left: `${pct(nowAbs)}%` }} />}
      {shifts.map((s) => {
        const bk = shBreak(s);
        if (!bk) return null;
        const l = pct(dayIdx * DAY + bk[0]);
        const r = pct(dayIdx * DAY + bk[1]);
        if (r - l <= 0) return null;
        return <div key={`b${s.id}`} className="absolute top-0 bottom-0" style={{ left: `${l}%`, width: `${r - l}%`, backgroundImage: 'repeating-linear-gradient(45deg,#e2e8f0 0 4px,transparent 4px 8px)' }} title={`${s.name} break ${s.breakStart}–${s.breakEnd}`} />;
      })}
      {downtimes
        .filter((d) => d.machineId === machineId && (lane === 'actual' || d.planned))
        .map((d) => {
          const ds = absOf(baseDate, d.startAt);
          const de = absOf(baseDate, d.endAt);
          if (de <= winS || ds >= winE) return null;
          const l = pct(ds);
          const r = pct(de);
          const colour = d.planned ? ['#e2e8f0', '#94a3b8'] : ['#cbd5e1', '#64748b']; // downtime = grey
          return (
            <div
              key={d.id}
              onClick={() => removeDowntime(d)}
              className={`group absolute z-[5] border-x cursor-pointer flex items-start justify-between gap-1 px-1 pt-0.5 overflow-hidden hover:brightness-95 ${d.planned ? 'top-0 bottom-0' : ''}`}
              style={{ ...(d.planned ? {} : { top: 7, height: 26, borderTop: `1px solid ${colour[1]}`, borderBottom: `1px solid ${colour[1]}` }), left: `${l}%`, width: `${r - l}%`, borderColor: colour[1], backgroundColor: d.planned ? undefined : '#e2e8f0', backgroundImage: `repeating-linear-gradient(135deg,${colour[0]} 0 4px,transparent 4px 8px)` }}
              title={`${d.planned ? 'Scheduled downtime' : 'Breakdown'} ${d.startAt.slice(11)}–${d.endAt.slice(11)}: ${d.reason} — click to remove`}
            >
              {r - l > 8 && <span className="text-[9px] font-medium text-slate-700 bg-white/80 rounded px-1 truncate">{d.reason} {d.startAt.slice(11)}–{d.endAt.slice(11)}</span>}
              <span className="text-[10px] leading-none text-rose-600 bg-white/90 rounded px-0.5 opacity-0 group-hover:opacity-100"><X size={10} /></span>
            </div>
          );
        })}
    </>
  );

  // A job that was put on hold shows a grey gap in its Actual bar (where the urgent job ran)
  const holdGap = (r) => {
    if (!r.a || !r.a.workedN || r.a.segs.length <= r.a.workedN) return null;
    const gs = r.a.segs[r.a.workedN - 1].e;
    const ge = r.a.segs[r.a.workedN].s;
    if (ge - gs <= 0 || ge <= winS || gs >= winE) return null;
    const l = pct(gs);
    const w = pct(ge) - l;
    if (w <= 0.15) return null;
    const urgentThere = rows.some((u) => u.isUrgent && u.id !== r.id && u.machineId === r.machineId && u.a && u.a.start < ge && u.a.end > gs);
    // not a real hold: the shift was completed, so the rest of the job waits for the next shift
    const dtLog = shiftLogs.find((l) => l.jobId === r.id && l.downtimeMin > 0 && absOf(baseDate, l.endAt) === ge);
    const nextShift = r.status !== 'HOLD' && !urgentThere && r.resumeAfter > 0 && !dtLog;
    return (
      <div
        key={`hold-${r.id}`}
        className={`absolute rounded-sm border text-[9px] text-slate-600 flex items-center justify-center overflow-hidden whitespace-nowrap ${dtLog ? 'border-slate-400' : 'border-dashed border-slate-400 bg-slate-100 text-slate-500'}`}
        style={{ left: `${l}%`, width: `${w}%`, top: 7, height: 26, ...(dtLog ? { backgroundImage: 'repeating-linear-gradient(135deg,#cbd5e1 0 4px,transparent 4px 8px)' } : {}) }}
        title={dtLog ? `Downtime ${dtLog.downtimeMin}m${dtLog.downtimeReason ? ` (${dtLog.downtimeReason})` : ''} — the job finishes ${dtLog.downtimeMin}m later` : `${r.operation} ${nextShift ? 'waits for the next shift' : 'on hold'} ${hm12(gs)}–${hm12(ge)}${urgentThere ? ' for an urgent job' : ''}`}
      >
        {w > 7 ? (dtLog ? `downtime ${dtLog.downtimeMin}m` : urgentThere ? 'on hold — urgent job' : nextShift ? 'continues next shift' : 'on hold') : ''}
      </div>
    );
  };

  // Minutes a job lost to downtime entered on it (shift entries, or "Job finished?" downtime = start→end time minus worked time).
  // Time pushed later only by downtime is not "late": the red late marks on the timeline leave it out.
  const lostOf = (j) => {
    let n = shiftLogs.filter((l) => l.jobId === j.id).reduce((s, l) => s + (Number(l.downtimeMin) || 0), 0);
    if (j.status === 'DONE' && j.a && !j.a.workedN) {
      const wall = Math.round(workMinBetween(j.a.start, j.a.end, machineIntervals(shifts, downtimes, j.machineId, 'actual', baseDate)));
      n = Math.max(n, wall - Math.round(j.a.dur));
    }
    return Math.max(n, 0);
  };
  const excuseFor = (r) => {
    if (!r.a) return 0;
    const chain = rows.filter((j) => j.machineId === r.machineId && j.a && j.a.start <= r.a.start);
    const from = Math.min(...chain.map((j) => j.a.start));
    // breakdowns (not scheduled downtime, which the plan already allows for) inside this stretch also explain a later end
    const brk = downtimes
      .filter((d) => d.machineId === r.machineId && !d.planned)
      .reduce((s, d) => s + Math.max(Math.min(absOf(baseDate, d.endAt), r.a.end) - Math.max(absOf(baseDate, d.startAt), from), 0), 0);
    return chain.reduce((s, j) => s + lostOf(j), 0) + brk;
  };
  // Plain-words reasons why a job runs later than planned: downtime on it, downtime of a job before it, breakdowns
  const delayReasons = (r) => {
    if (!r.a) return [];
    const out = [];
    const whyOf = (j) => [...new Set(shiftLogs.filter((l) => l.jobId === j.id && l.downtimeMin > 0 && l.downtimeReason).map((l) => l.downtimeReason))].join(', ');
    const chain = rows.filter((j) => j.machineId === r.machineId && j.a && j.a.start <= r.a.start);
    chain.forEach((j) => {
      const lost = lostOf(j);
      if (lost > 0) {
        const why = whyOf(j) || 'reason not recorded';
        out.push(j.id === r.id ? `Downtime ${lost}m (${why}) — so it finishes ${lost}m later.` : `${j.operation} had downtime ${lost}m (${why}) — so this job starts ${lost}m later.`);
      }
      downtimes
        .filter((d) => d.machineId === r.machineId && !d.planned && absOf(baseDate, d.endAt) > j.a.start && absOf(baseDate, d.startAt) < j.a.end)
        .forEach((d) => out.push(`${j.id === r.id ? 'Breakdown' : `Breakdown during ${j.operation}`} ${d.startAt.slice(11)}–${d.endAt.slice(11)}${d.reason ? ` (${d.reason})` : ''}.`));
    });
    const uniq = [...new Set(out)];
    if (!uniq.length && r.delay > 0) uniq.push(`Runs ${fmtDur(r.delay)} behind its plan: the jobs before it on this machine finished later than planned.`);
    return uniq;
  };

  // A finished job whose worked minutes are shorter than its start→end time lost the difference to downtime
  // (entered in "Job finished?"): show those minutes at the end of its bar as the grey hatched downtime block.
  const doneDowntime = (r) => {
    if (r.status !== 'DONE' || !r.a || r.a.workedN) return null;
    const wall = Math.round(workMinBetween(r.a.start, r.a.end, machineIntervals(shifts, downtimes, r.machineId, 'actual', baseDate)));
    const lost = wall - Math.round(r.a.dur);
    if (lost < 1) return null;
    // the downtime was entered with its own start–end: it is drawn at that time (breakdown block), not at the end of the bar
    if (downtimes.some((d) => d.machineId === r.machineId && !d.planned && Math.round(absOf(baseDate, d.endAt) - absOf(baseDate, d.startAt)) === lost)) return null;
    const gs = r.a.end - lost;
    if (r.a.end <= winS || gs >= winE) return null;
    const why = [...new Set(shiftLogs.filter((l) => l.jobId === r.id && l.downtimeMin > 0 && l.downtimeReason).map((l) => l.downtimeReason))].join(', ');
    const l = pct(gs);
    const w = pct(r.a.end) - l;
    if (w <= 0.15) return null;
    return (
      <div
        key={`dt-${r.id}`}
        className="absolute z-[5] rounded-sm border border-slate-400 text-[9px] font-medium text-slate-700 flex items-center justify-center overflow-hidden whitespace-nowrap"
        style={{ left: `${l}%`, width: `${w}%`, top: 7, height: 26, backgroundImage: 'repeating-linear-gradient(135deg,#cbd5e1 0 4px,transparent 4px 8px)' }}
        title={`Downtime ${lost}m${why ? ` — ${why}` : ''} • ${hm12(gs)}–${hm12(r.a.end)}\nWhy extended: the machine stood still ${lost}m, so the job's end moved ${lost}m later (worked time ${fmtDur(r.a.dur)}).`}
      >
        {w > 4 ? <span className="bg-white/80 rounded px-1">downtime {lost}m{why && w > 14 ? ` · ${why}` : ''}</span> : ''}
      </div>
    );
  };

  // Plan bar = top half of the row (light). Actual bar = bottom half (solid when started/done, dashed when only expected).
  const barsFor = (r, mode, force = false) => {
    const sch = mode === 'plan' ? r.p : r.a;
    if (!sch) return [];
    // a pending job that still runs exactly as planned has no actual bar yet (unless it is drawn inside a held job's line)
    if (!force && mode === 'actual' && r.status === 'PENDING' && r.p && r.a.start === r.p.start && r.a.end === r.p.end) return [];
    const colour = colorOf(r);
    const tint = r.isUrgent ? TL.urgentBg : r.status === 'HOLD' ? TL.holdBg : TL.doneBg;
    // Setup 1, Setup 2 ... of one operation sit side by side: each gets its own shade (and an S1 / S2 tag) so they can be told apart
    const setupNo = Number((String(r.operation || '').match(/Setup (\d+)\s*$/) || [])[1]) || 0;
    const shade = PLAN_SHADES[Math.max(setupNo - 1, 0) % PLAN_SHADES.length];
    const actualGreen = setupNo % 2 === 0 && setupNo > 0 ? '#15803d' : colour;
    const excuse = mode === 'actual' ? excuseFor(r) : 0; // minutes lost to downtime: not counted as late
    return sch.segs
      .map((sg, i) => ({ sg, i }))
      .filter(({ sg }) => sg.e > winS && sg.s < winE)
      .flatMap(({ sg, i }) => {
        // a running job is in process: solid up to NOW (worked so far), dashed after NOW (still to do)
        const splitAt = nowOn && mode === 'actual' && r.status === 'RUNNING' && sg.s < nowAbs && nowAbs < sg.e ? nowAbs : null;
        const basePieces = splitAt ? [{ s: sg.s, e: splitAt }, { s: splitAt, e: sg.e }] : [{ s: sg.s, e: sg.e }];
        // the bar stops where a breakdown is drawn and goes on after it, so the grey breakdown block never hides the bar's text
        const cuts = mode === 'actual'
          ? downtimes.filter((d) => d.machineId === r.machineId && !d.planned).map((d) => [absOf(baseDate, d.startAt), absOf(baseDate, d.endAt)]).sort((x, y) => x[0] - y[0])
          : [];
        const pieces = basePieces.flatMap((bp) => {
          let rest = [bp];
          cuts.forEach(([cs, ce]) => {
            rest = rest.flatMap((q) => (ce <= q.s || cs >= q.e ? [q] : [{ s: q.s, e: Math.max(cs, q.s) }, { s: Math.min(ce, q.e), e: q.e }].filter((z) => z.e > z.s)));
          });
          return rest;
        });
        return pieces.map((pc, pi) => {
        const l = pct(pc.s);
        const w = pct(pc.e) - l;
        if (w <= 0.15) return null;
        // dashed = still only expected: a pending job, or the part of a held job that runs after the hold
        // Now OFF: a running job is not split at the clock — what is not yet recorded as worked stays dashed (in process),
        // so it never looks finished (solid green) before it is marked Done
        const projected = mode === 'actual' && (r.status === 'PENDING' || (nowOn && r.status === 'RUNNING' && pc.s >= nowAbs) || (!nowOn && r.status === 'RUNNING' && i >= (r.a?.workedN || 0)) || (r.status === 'HOLD' && i >= (r.a.workedN || 0)) || (r.resumeAfter > 0 && pc.s >= r.resumeAfter));
        const late = mode === 'actual' && sg.e - excuse > (r.p ? r.p.end : sg.e);
        const lateEdge = late && pc.e === sg.e; // the red end stripe only at the real end of the bar
        return (
          <div
            key={`${r.id}-${mode}-${i}-${pi}`}
            onClick={() => setSelectedId(r.id)}
            className={`absolute rounded-sm text-[10px] px-1.5 overflow-hidden whitespace-nowrap flex items-center cursor-pointer ${selectedId === r.id ? 'ring-2 ring-slate-900' : ''}`}
            style={{
              left: `${l}%`,
              width: `${w}%`,
              top: 7,
              height: 26,
              // plan = light blue; actual = solid; expected = dashed with a light tint; expected but late = red dashed
              background: mode === 'plan' ? shade.bg : projected ? (late ? TL.lateBg : tint) : r.status === 'HOLD' || r.isUrgent ? colour : actualGreen,
              color: mode === 'plan' ? shade.text : projected ? (late ? TL.late : colour) : '#fff',
              border: mode === 'plan' ? `1px solid ${shade.border}` : projected ? `1.5px dashed ${late ? TL.late : colour}` : `1px solid ${r.status === 'HOLD' || r.isUrgent ? colour : actualGreen}`,
              boxShadow: lateEdge && !projected ? `inset -4px 0 0 ${TL.late}` : 'none'
            }}
            title={`${r.operation}${r.partCode || r.part ? ` — ${[r.partCode, r.part !== r.partCode ? r.part : '', r.partName].filter(Boolean).join(' ')}` : ''}${r.woNumber ? ` • ${r.woNumber}` : ''} • ${mode === 'plan' ? 'Plan' : projected ? 'Expected' : 'Actual'} ${stamp(pc.s)} – ${stamp(pc.e)} • ${r.qty} × ${r.cycleMin}m = ${Math.round(mode === 'plan' ? r.planned : r.actualDur)}m`}
          >
            {(() => {
              // two lines like a Gantt bar: job name, then its time range
              const t0 = hm12(Math.max(pc.s, winS));
              const t1 = hm12(Math.min(pc.e, winE));
              if (w > 9) return <div className="leading-tight min-w-0"><div className="font-semibold truncate">{r.isUrgent ? '⚡ ' : ''}{r.partCode || r.part || r.operation}{setupNo ? ` · S${setupNo}` : ''}{late && projected ? ' · Late' : ''}</div><div className="opacity-90 text-[9px] truncate">{mode === 'actual' && projected ? 'Expected ' : ''}{t0}–{t1}</div></div>;
              if (w > 3.5) return <div className="leading-tight min-w-0"><div className="font-semibold truncate">{r.isUrgent ? '⚡' : setupNo ? `S${setupNo}` : r.operation}</div><div className="opacity-90 text-[9px] truncate">{t0}</div></div>;
              return r.isUrgent && w > 1.5 ? '⚡' : '';
            })()}
            {mode === 'plan' && r.status !== 'DONE' && w > 6 && (
              <button
                type="button"
                className="absolute right-0.5 top-0.5 h-4 w-4 flex items-center justify-center rounded bg-white/80 text-blue-700 hover:bg-white"
                title="Edit planned job"
                onClick={(e) => { e.stopPropagation(); openEdit(r); }}
              >
                <Pencil size={10} />
              </button>
            )}
          </div>
        );
        });
      });
  };
  /* ------------------------------ week grid -------------------------- */
  const weekStart = Math.floor(dayIdx / 7) * 7;
  const weekCell = (machineId, d) => {
    const s = d * DAY + viewStart;
    const e = d * DAY + viewEnd;
    const used = rows.filter((r) => r.machineId === machineId).reduce((sum, r) => sum + overlap(r.p?.segs, s, e), 0);
    const down = downtimes.some((x) => x.machineId === machineId && absOf(baseDate, x.endAt) > s && absOf(baseDate, x.startAt) < e);
    return { util: capacity ? (used / capacity) * 100 : 0, used, down };
  };
  const cellTone = (u) => (u <= 0 ? 'bg-slate-50 text-slate-400' : u < 50 ? 'bg-emerald-100 text-emerald-800' : u < 85 ? 'bg-emerald-300 text-emerald-900' : u <= 100 ? 'bg-amber-300 text-amber-900' : 'bg-rose-300 text-rose-900');

  /* ------------------------------ reports ---------------------------- */
  const machineReport = machines.map((m) => {
    const mr = rows.filter((r) => r.machineId === m.id);
    const planned = mr.reduce((s, r) => s + r.planned, 0);
    const act = mr.reduce((s, r) => s + r.actualDur, 0);
    const dtm = downtimes.filter((d) => d.machineId === m.id).reduce((s, d) => s + (absOf(baseDate, d.endAt) - absOf(baseDate, d.startAt)), 0);
    const finishPlan = mr.length ? Math.max(...mr.map((r) => r.p.end)) : 0;
    const finishAct = mr.length ? Math.max(...mr.map((r) => r.a.end)) : 0;
    return { ...m, planned, act, dt: dtm, delay: finishAct - finishPlan, finishAct, eff: act ? Math.min((planned / act) * 100, 999) : 100, count: mr.length };
  });
  const shiftReport = shifts.map((sh) => {
    let runMin = 0;
    for (let d = 0; d < 40; d += 1) {
      const s0 = d * DAY + toMin(sh.start);
      const e0 = d * DAY + shEnd(sh);
      rows.forEach((r) => {
        runMin += overlap(r.a?.segs, s0, e0);
      });
    }
    return { ...sh, run: runMin, perDay: shWork(sh) };
  });
  const maxRun = Math.max(1, ...shiftReport.map((s) => s.run));

  /* =============================== render ============================ */
  // The page layout always shows at once; only the tables / lists show skeleton rows while data loads.
  if (!loading && loadError && !machines.length && !shifts.length) {
    return (
      <div className="p-8">
        <div className="max-w-xl bg-rose-50 border border-rose-200 rounded-xl p-4 text-sm text-rose-800 space-y-3">
          <div className="font-medium">The production schedule could not be loaded.</div>
          <div className="text-xs">{loadError}</div>
          <button className={btnPrimary} onClick={retryLoad}><RefreshCw size={14} /> Retry</button>
        </div>
      </div>
    );
  }

  // Plan a job form: used in the "Plan a job" tab and in the "+ Plan job" pop-up on the Day plan
  // wide = the "+ Plan job" pop-up: landscape layout (job details on the left, setups and timing on the right).
  // Same fields and the same logic in both layouts — only the arrangement differs.
  const planJobFormFor = (wide) => (
    <Section title="Plan a job" hint="times are calculated for you">
        {urgentCtx && (
          <div className="bg-rose-50 border border-rose-200 rounded-lg p-2.5 text-xs text-rose-800 flex items-start justify-between gap-2">
            <div>
              ⚡ <b>Urgent job on {machineName(urgentCtx.machineId)}</b>, starts at <b>{(startFixed || urgentCtx.holdDt).slice(11)}</b>.
              <div className="text-rose-700/90 mt-0.5">
                {urgentCtx.alreadyHeld ? 'The job' : 'The running job'} <b>{urgentCtx.label}</b> {urgentCtx.alreadyHeld ? 'is already on hold' : `is put on hold at ${(startFixed || urgentCtx.holdDt).slice(11)} after running ${fmtDur(heldPatch ? heldPatch.worked : urgentCtx.worked)}`} and continues after the urgent job.
              </div>
            </div>
            <button className="text-rose-400 hover:text-rose-700" onClick={() => setUrgentCtx(null)} title="Cancel urgent job"><X size={14} /></button>
          </div>
        )}
      <div className={wide ? 'grid grid-cols-1 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] gap-5 items-start text-[11px] text-slate-500' : 'space-y-2 text-[11px] text-slate-500'}>
      {/* left (wide) — job details: work order, operation, quantity, operator, machine */}
      <div className={wide ? 'space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5' : 'space-y-2'}>
        {wide && <div className="flex items-center gap-1.5 pb-1 text-xs font-semibold text-slate-700 border-b border-slate-200"><ClipboardList size={13} className="text-indigo-500" /> Job details</div>}
        <label className="block"><b className="text-indigo-600">1</b> Assembly / main part (from work orders)
          <SearchSelect
            value={asmId}
            // a part picked here (listed under its assembly) selects the assembly and that part in one go
            onChange={(v) => {
              const s = String(v ?? '');
              if (s.startsWith('part:')) {
                const part = workOrders.find((w) => String(w.id) === s.slice(5));
                if (part) { setAsmId(part.parentWoId); pickWorkOrder(part.id); return; }
              }
              pickAssembly(v);
            }}
            placeholder={loading ? 'Loading…' : asmList.length ? 'Select assembly… (type to search)' : 'No open work orders'}
            options={(() => {
              // grouped: assemblies (work orders with parts) first, then single main parts. The sub-parts of an
              // assembly are not listed here: they are picked in "Part of this assembly" below
              const all = asmList.map((w) => {
                const n = partsOf(w.id).length;
                return { value: w.id, n, label: `${w.part}${w.name ? ` — ${w.name}` : ''} • ${w.woNumber} • Qty ${w.qty}${n ? ` • ${n} part${n > 1 ? 's' : ''}` : ''}` };
              });
              const asms = all.filter((o) => o.n > 0);
              const parts = all.filter((o) => o.n === 0);
              return [
                ...asms.map(({ n, ...o }) => ({ ...o, group: `Assembly (${asms.length})` })),
                ...parts.map(({ n, ...o }) => ({ ...o, group: `Part (${parts.length})` }))
              ];
            })()}
          />
        </label>
        {selAsm && asmParts.length > 0 && (
        <label className="block"><b className="text-indigo-600">↳</b> Part of this assembly ({asmParts.length})
          <SearchSelect
            value={job.woId}
            onChange={pickWorkOrder}
            placeholder="Select part… (type to search)"
            options={[
              { value: selAsm.id, group: 'Assembly', label: `The assembly itself — ${selAsm.part} • ${selAsm.woNumber} • Qty ${selAsm.qty}` },
              ...[
                ['NONE', 'Part'],
                ['PLANNED', 'Planned — not started'],
                ['IN_PROGRESS', 'In progress'],
                ['COMPLETED', 'Completed']
              ].flatMap(([key, title]) => {
                const list = asmParts.filter((w) => (w.scheduleStatus || 'NONE') === key);
                return list.map((w) => ({
                  value: w.id,
                  group: `${title} (${list.length})`,
                  label: `${key === 'COMPLETED' ? '✓ ' : key === 'IN_PROGRESS' ? '▶ ' : key === 'PLANNED' ? '• ' : ''}${w.part}${w.name ? ` — ${w.name}` : ''} • ${w.woNumber} • Qty ${w.qty}${w.jobs ? ` • ${w.doneJobs}/${w.jobs} jobs done` : ''}`
                }));
              })
            ]}
          />
        </label>
        )}
        {selWo && (
          <span className={`block -mt-1 text-[10px] ${selWo.scheduleStatus === 'COMPLETED' ? 'text-emerald-600' : selWo.scheduleStatus === 'IN_PROGRESS' ? 'text-blue-600' : selWo.scheduleStatus === 'PLANNED' ? 'text-slate-600' : 'text-amber-600'}`}>
            <b>{selWo.part}</b>{selAsm && selAsm.id !== selWo.id ? ` (part of ${selAsm.part})` : ''}:{' '}
            {selWo.scheduleStatus === 'COMPLETED' && `✓ all ${selWo.jobs} planned jobs are done. Plan again only for extra or rework pieces.`}
            {selWo.scheduleStatus === 'IN_PROGRESS' && `▶ ${selWo.doneJobs} of ${selWo.jobs} jobs done, ${selWo.activeJobs} running / on hold.`}
            {selWo.scheduleStatus === 'PLANNED' && `• ${selWo.jobs} job${selWo.jobs > 1 ? 's' : ''} planned, waiting to start.`}
            {(selWo.scheduleStatus || 'NONE') === 'NONE' && 'Not planned yet.'}
            {setups.length > 0 && (() => {
              // Operation by operation: what is already planned and what is still left to plan
              const isFull = (s) => (s.plannedQty || 0) >= selWo.qty;
              const planned = setups.filter(isFull);
              const left = setups.filter((s) => !isFull(s));
              return (
                <span className="block mt-0.5 text-slate-600">
                  {planned.length > 0 && <span className="block text-emerald-600">✓ Planned ({planned.length}): {planned.map((s) => s.name).join(', ')}</span>}
                  {left.length > 0
                    ? <span className="block text-amber-700">○ Still to plan ({left.length}): {left.map((s) => s.name).join(', ')} — pick the next one in <b>2 Setup / operation</b>.</span>
                    : <span className="block text-emerald-600">All {setups.length} operations are fully planned.</span>}
                </span>
              );
            })()}
          </span>
        )}
        <label className="block"><b className="text-indigo-600">2</b> Setup / operation
          <SearchSelect
            disabled={!setups.length}
            value={planLot != null && (selSetup?.plans || []).length > 1 ? `${job.setup}#plan${planLot}` : job.setup}
            onChange={pickOperationOrPlan}
            placeholder={job.woId && !setups.length ? (setupsError ? `Could not load operations: ${setupsError}` : 'No operations found for this work order') : 'Select setup…'}
            options={setups
              .filter((s) => !isGroupedSetup(s) && (!rowMachineId || runsOn(s, rowMachineId)))
              .flatMap((s) => {
                // an operation with Plan 1, Plan 2 … (Configure Work Order): one entry per plan, each scheduled on its own;
                // plans already scheduled are not listed
                if (!s.outsource && (s.plans || []).length > 1) {
                  const kind = s.type === 'Other' ? 'In-house' : s.type;
                  return planStatusList(s).map((p, k) => ({
                    full: p.scheduled,
                    value: `${s.name}#plan${p.lot}`,
                    group: p.scheduled ? 'Already planned' : 'Still to plan',
                    label: `${s.name} (${kind}) • Plan ${k + 1} • ${p.q} qty${p.setups.length > 1 ? ` • ${p.setups.length} setups` : ''} • ${p.partly ? 'partly scheduled' : 'not scheduled'}`
                  }));
                }
                return [s];
              })
              .map((s) => {
                if (s.value) return s; // a plan entry, built above
                // one entry per operation: its setups count together (all planned = fully planned)
                const grp = setupGroupOf(s);
                const woQty = selWo ? selWo.qty : 0;
                const doneCnt = grp.filter((x) => (x.plannedQty || 0) >= woQty && (x.plannedQty || 0) > 0).length;
                const planned = s.plannedQty || 0;
                const full = doneCnt === grp.length;
                const status = grp.length > 1
                  ? (full ? ' • fully planned ✓' : doneCnt ? ` • ${doneCnt} of ${grp.length} setups planned` : ' • not planned yet')
                  : (!planned ? ' • not planned yet' : full ? ' • fully planned ✓' : ` • ${planned} of ${woQty} planned`);
                const setupsTxt = grp.length > 1 ? ` • ${grp.length} setups` : '';
                return { full, value: s.name, group: full ? 'Already planned' : 'Still to plan', label: `${s.name} (${s.outsource ? 'Outsource' : s.type === 'Other' ? 'In-house' : s.type})${setupsTxt}${status}` };
              })
              // operations already fully planned are not listed — only what is still to plan
              .filter((o) => !o.full)
              .sort((a, b) => Number(a.full) - Number(b.full))}
          />
        </label>
        {rowMachineId && setups.length > 0 && !setups.some((s) => runsOn(s, rowMachineId)) && (
          <span className="block -mt-1 text-[10px] text-amber-700">No operation of this part runs on <b>{machineName(rowMachineId)}</b>. Choose another machine in <b>4 Machine</b>.</span>
        )}
        {/* the picked production plan (Plan 1, Plan 2 … from Configure Work Order) and how far the plans are scheduled */}
        {selWo && selSetup && planLot != null && (selSetup.plans || []).length > 1 && (() => {
          const list = planStatusList(selSetup);
          const k = list.findIndex((p) => p.lot === planLot);
          const total = list.reduce((t, p) => t + p.q, 0);
          const schedQty = Math.min(selSetup.plannedQty || 0, selWo.qty);
          return (
            <span className="block -mt-1 text-[10px] leading-snug text-slate-500">
              <b className="text-indigo-700">Plan {k + 1}</b>{k >= 0 ? ` • ${list[k].q} qty${list[k].startAt ? ` • plan start ${list[k].startAt.replace('T', ' ')}` : ''}` : ''}
              <span className="block">{list.length} plans • {total} / {selWo.qty} planned • {schedQty} scheduled</span>
            </span>
          );
        })()}
        <div className="grid grid-cols-2 gap-2">
          <label className="block"><b className="text-indigo-600">3</b> Quantity
            <input type="number" min="1" className={`${inputCls} block w-full`} value={job.qty} onChange={(e) => setJob({ ...job, qty: e.target.value })} />
            {selWo && selSetup && (() => {
              const planned = selSetup.plannedQty || 0;
              const balance = Math.max(selWo.qty - planned, 0);
              const after = Math.max(balance - qtyN, 0);
              return (
                <span className="block mt-1 text-[10px] leading-snug">
                  <span className="text-slate-500">WO {selWo.qty} • planned {planned} • balance <b className="text-slate-700">{balance}</b></span>
                  {qtyN > balance ? (
                    <span className="block text-rose-600">{qtyN - balance} more than the balance{balance === 0 ? ' — this operation is already fully planned' : ''}</span>
                  ) : qtyN < balance ? (
                    <span className="block text-amber-600">{after} will still be left to plan later</span>
                  ) : (
                    <span className="block text-emerald-600">Plans the full balance</span>
                  )}
                </span>
              );
            })()}
          </label>
          {isOutsource ? (
            <label className="block">Due date
              <input type="date" className={`${inputCls} block w-full`} value={job.dueDate || iso(addDays(baseDate, dayIdx + 3))} onChange={(e) => setJob({ ...job, dueDate: e.target.value })} />
            </label>
          ) : (
            <label className="block"><b className="text-indigo-600">5</b> Operator
              <SearchSelect
                disabled={!selSetup}
                value={jobOperatorId ?? ''}
                onChange={(v) => setJob({ ...job, operatorId: v })}
                placeholder="Unassigned"
                options={[
                  { value: '', label: 'Unassigned' },
                  ...operators.map((o) => {
                    const busy = operatorClash(o.id, newJobWindow[0], newJobWindow[1], planExclude).length > 0;
                    return { value: o.id, disabled: busy, label: `${operatorOptionLabel(o, newJobWindow[0], newJobWindow[1], planExclude)}${busy ? ' — not available at this time' : ''}` };
                  })
                ]}
              />
              {planBlocked && (
                <span className="block mt-1 text-[10px] text-rose-600 font-medium">
                  ⛔ {opName(planBlocked.opId)} is busy at this time ({clashText(planBlocked.list)}). Choose another operator, or change the machine / start time.
                </span>
              )}
              {jobOperatorId != null && (() => {
                const ld = operatorLoad(jobOperatorId);
                if (!ld.jobs.length) return <span className="block mt-1 text-[10px] text-emerald-600">{opName(jobOperatorId)} is free — no other jobs.</span>;
                const clash = clashesWith(ld, newJobWindow[0], newJobWindow[1]) || [];
                return (
                  <span className={`block mt-1 text-[10px] ${clash.length ? 'text-rose-600' : 'text-amber-600'}`}>
                    {opName(jobOperatorId)} is busy {fmtDur(ld.mins)} on {ld.jobs.length} job{ld.jobs.length > 1 ? 's' : ''}, till {stamp(ld.until)}
                    {clash.length ? ` — clashes with ${clash.map((r) => `${machineName(r.machineId)} (${hm12(r.a.start)}–${hm12(r.a.end)})`).join(', ')}` : ''}
                  </span>
                );
              })()}
            </label>
          )}
        </div>
        {isOutsource ? (
          <label className="block">Vendor
            <input className={`${inputCls} block w-full`} placeholder="Vendor name" value={job.vendor} onChange={(e) => setJob({ ...job, vendor: e.target.value })} />
          </label>
        ) : (
          <label className="block"><b className="text-indigo-600">4</b> Machine
            <SearchSelect
              disabled={!rowMachineId && !candidates.length}
              value={jobMachineId}
              onChange={(v) => (rowMachineId ? pickRowMachine(Number(v)) : setJob({ ...job, machineId: v, operatorId: '' }))}
              placeholder="—"
              options={(rowMachineId ? machines : candidates).map((m) => ({ value: m.id, label: `${m.name} • free ${stamp(machineFreeAt(m.id))}${m.id === bestId ? ' ★' : ''}` }))}
            />
          </label>
        )}
        {selSetup && isOutsource && (
          <div className="bg-indigo-50/60 border border-indigo-100 rounded-md px-2.5 py-2 text-xs text-slate-700">Vendor job • Qty <b>{qtyN}</b></div>
        )}
      </div>
      {/* right (wide) — setups, start / end time, and the save button */}
      <div className="space-y-2 min-w-0">
        {wide && (
          <div className="flex items-center gap-1.5 pb-1 text-xs font-semibold text-slate-700 border-b border-slate-200"><CalendarClock size={13} className="text-indigo-500" /> Setups &amp; timing</div>
        )}
        {wide && !selSetup && (
          <div className="flex h-40 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50/50 text-xs text-slate-400">
            Pick the work order and the operation on the left — its setups, machine and times appear here.
          </div>
        )}
        {selSetup && !isOutsource && (
          <div className="border border-slate-200 rounded-lg p-2.5 space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-xs font-medium text-slate-700">Setups for {selSetup.name} <span className="font-normal text-slate-400">— each setup has its own cycle time</span></div>
              <button className={btnGhost} onClick={addSetupRow}><Plus size={12} /> Add setup</button>
            </div>
            {/* One horizontal row per setup (fits the form, no side scroll):
                Setup | Execution time | Machine | Start → End | remove */}
            <div className="rounded-lg border border-slate-200 bg-white">
              <table className="w-full table-fixed text-xs">
                <colgroup>
                  <col className="w-[96px]" />
                  <col className="w-[104px]" />
                  <col className="w-[104px]" />
                  <col />
                  <col className="w-[300px]" />
                  <col className="w-[32px]" />
                </colgroup>
                <thead className="bg-slate-50 border-b border-slate-100">
                  <tr className="text-[10px] font-medium text-slate-500 whitespace-nowrap">
                    <th className="px-2 py-1.5 text-left">Setup</th>
                    <th className="px-1 py-1.5 text-left text-indigo-600">Execution time</th>
                    <th className="px-1 py-1.5 text-left text-amber-600">Setup overtage</th>
                    <th className="px-1 py-1.5 text-left">Machine</th>
                    <th className="px-1 py-1.5 text-left">Start time <span className="font-normal text-slate-400">→ end (auto)</span></th>
                    <th />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rowsEff.map((r, i) => {
                    return (
                      <tr key={i} className="align-middle">
                        <td className="px-2 py-2">
                          <div className="flex items-center gap-1">
                            <span className="h-5 min-w-[1.4rem] px-1 flex items-center justify-center rounded bg-indigo-100 text-[10px] font-bold text-indigo-700">S{r.name.replace(/\D/g, '') || i + 1}</span>
                            <span className="font-semibold text-slate-800 truncate">{r.name}</span>
                          </div>
                          {r.planEnd && <div className="mt-0.5 text-[9px] leading-tight text-slate-400" title="End saved on the production plan">Plan end {new Date(r.planEnd).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}</div>}
                        </td>
                        {/* Execution time comes from the work order / production plan (net time and setup time are not edited here) */}
                        <td className="px-1 py-2 whitespace-nowrap" title={`${r.qty} × ${r.cycle}m + ${r.setup}m setup`}>
                          <span className="inline-flex h-7 items-center rounded-md border border-indigo-100 bg-indigo-50 px-2 font-semibold text-indigo-700">{Math.round((r.setup + r.qty * r.cycle) * 100) / 100} min</span>
                        </td>
                        {/* Setup overtime: extra minutes for this setup — added to its time, so its end moves later */}
                        <td className="px-1 py-2">
                          <div className="relative">
                            <input type="number" min="0" placeholder="0" title="Setup overtage (min) — added to this setup's time"
                              className="h-7 w-full pl-2 pr-8 text-xs border border-amber-200 rounded-md bg-amber-50/60 focus:outline-none focus:ring-2 focus:ring-amber-200 focus:border-amber-400"
                              value={setupRows[i].over ?? ''}
                              // more (or less) overtime moves the setups after it: they go back to Auto (start when the previous one ends)
                              onChange={(e) => { const v = e.target.value; setSetupRows((prev) => prev.map((x, k) => (k === i ? { ...x, over: v } : k > i ? { ...x, startAt: '' } : x))); }} />
                            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">min</span>
                          </div>
                        </td>
                        <td className="px-1 py-2">
                          {/* Machine of this setup — by default the machine chosen in 4, can be changed per setup */}
                          <SearchSelect
                            small
                            listMax={170}
                            disabled={!candidates.length}
                            value={r.machineId || ''}
                            onChange={(v) => setRow(i, { machineId: v })}
                            placeholder="—"
                            options={candidates.map((m) => ({ value: m.id, label: `${m.name} • free ${stamp(machineFreeAt(m.id))}${m.id === bestId ? ' ★' : ''}` }))}
                          />
                        </td>
                        <td className="px-1 py-2">
                          {/* Start of this setup — automatic until typed. End = start + final time */}
                          <div className="rounded-md border border-blue-300 bg-blue-50 px-1 py-1 [&>span]:flex-nowrap [&>span]:gap-0.5 [&_select]:h-7 [&_select]:text-[11px] [&_input]:h-7 [&_input]:text-[11px] [&_input]:px-1 [&_input[type=date]]:w-[108px]">
                            <DateTime12 live typeHour
                              value={(i === 0 ? job.startAt : r.startAt) || (jobPreviews[i] ? toInputDt(jobPreviews[i].start) : '')}
                              onChange={(v) => setRowStart(i, v)}
                            />
                          </div>
                          <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-600">
                            <Clock size={11} className="text-indigo-400" />
                            <span>ends <b className="text-indigo-800">{jobPreviews[i] ? dtLabel(jobPreviews[i].end) : '—'}</b></span>
                            {i > 0 && r.startAt && <button className="ml-auto text-[10px] text-indigo-600 hover:underline" onClick={() => setRowStart(i, '')}>Auto</button>}
                          </div>
                        </td>
                        <td className="py-2 text-center">
                          <button className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-30" disabled={rowsEff.length === 1} onClick={() => removeSetupRow(i)} title="Remove setup"><Trash2 size={13} /></button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="flex justify-between text-xs text-slate-700 bg-indigo-50/60 border border-indigo-100 rounded-md px-2.5 py-1.5">
              <span>Total <b className="text-indigo-700">{fmtDur(jobTotalAll)}</b>{rowsEff.length > 1 && <span className="text-slate-400"> ({rowsEff.map((r) => fmtDur(r.setup + r.over + r.qty * r.cycle)).join(' + ')})</span>}</span>
              {opName(jobOperatorId) && <span>Operator <b>{opName(jobOperatorId)}</b></span>}
            </div>
          </div>
        )}
        {selSetup && !isOutsource && (
          <div className="space-y-1.5">
            {/* Start time is set per setup in the table above (Setup 1 start = the job's start) */}
            {/* Start / End saved on the production plan for this operation (and its last setup) */}
            {(() => {
              const re = /\s*·\s*Setup\s+(\d+)\s*$/i;
              const base = selSetup.name.replace(re, '').trim().toLowerCase();
              const group = re.test(selSetup.name) ? [selSetup] : setups.filter((x) => x.name.replace(re, '').trim().toLowerCase() === base);
              const st = selSetup.startAt;
              const en = group.map((x) => x.endAt).filter(Boolean).sort().pop();
              if (!st && !en) return null;
              const fmt = (v) => new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
              return (
                <div className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                  From production plan: start <b>{st ? fmt(st) : '—'}</b> → end <b>{en ? fmt(en) : '—'}</b>
                  {st && job.startAt !== st && <button className="ml-2 text-indigo-600 hover:underline" onClick={() => setRowStart(0, st)}>Use plan start</button>}
                </div>
              );
            })()}
            {jobPreviews.length > 0 && (
              <div className="flex items-start justify-between gap-2 rounded-md bg-indigo-50/70 px-2.5 py-1.5 text-[11px] text-slate-600">
                <span>
                  ℹ Starts <b>{dtLabel(jobPreviews[0].start)}</b> + {durHM(jobTotalAll)} = ends <b>{dtLabel(jobPreviews[jobPreviews.length - 1].end)}</b>
                  {startFixed && jobPreviews[0].start > absOf(baseDate, startFixed) && (
                    <span className="block text-amber-700">The machine is busy until {dtLabel(jobPreviews[0].start)}, so the job starts then.</span>
                  )}
                </span>
                {job.startAt && <button className="shrink-0 text-indigo-600 hover:underline" onClick={() => setRowStart(0, '')}>Auto</button>}
              </div>
            )}
          </div>
        )}
        {urgentCtx && selSetup && !isOutsource && (
          <div className={`border rounded-lg p-2.5 space-y-1 text-xs ${urgentImpact.length ? 'border-rose-200 bg-rose-50/60' : 'border-emerald-200 bg-emerald-50/60'}`}>
            <div className="font-medium text-slate-800">What happens on {machineName(urgentCtx.machineId)}</div>
            {jobPreviews[0] && <div className="text-rose-700"><b>URGENT</b> runs {stamp(jobPreviews[0].start)} → {stamp(jobPreviews[jobPreviews.length - 1].end)}</div>}
            {urgentImpact.length === 0 && <div className="text-emerald-700">No other job moves.</div>}
            {urgentImpact.map(({ r, after, push }) => (
              <div key={r.id} className="text-slate-700">
                • <b>{r.operation}</b>{r.id === urgentCtx.heldId ? ' (on hold)' : ''} → {stamp(after.start)}–{stamp(after.end)} <span className="text-rose-600">(+{fmtDur(push)} later)</span>
              </div>
            ))}
          </div>
        )}
        <button className={`${btnPrimary} w-full`} disabled={!selSetup || !qtyN || (!isOutsource && (!jobMachineId || rowsEff.some((r) => !r.qty) || !!planBlocked))} onClick={planJob}>
          <Plus size={14} /> {isOutsource ? 'Send to vendor' : urgentCtx ? 'Add urgent job' : rowsEff.length > 1 ? `Add ${rowsEff.length} setups to schedule` : 'Add to schedule'}
        </button>
      </div>
      </div>
    </Section>
  );

  return (
    <div className="space-y-4">
      {notice && (
        <div className={`fixed top-4 right-4 z-50 px-4 py-2 rounded-lg text-xs shadow-lg border ${notice.type === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>{notice.text}</div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl text-slate-900 flex items-center gap-2"><CalendarClock size={20} className="text-indigo-600" /> Production Planning &amp; Scheduling</h1>
          <p className="text-slate-500 text-xs">Plan every machine, every day. Enter actual time when a job finishes and the rest of the day re-plans itself.</p>
        </div>
        <button
          type="button"
          className="h-7 w-7 flex items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50 transition-colors"
          onClick={() => setKpiOpen((o) => !o)}
          aria-expanded={kpiOpen}
          title={kpiOpen ? 'Hide summary cards' : 'Show summary cards'}
        >
          {kpiOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>

      {!loading && !machines.length && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg px-4 py-3">No active workstations found. Add machines in <b>Workstations</b> first, then they appear here.</div>
      )}

      {/* KPIs for the selected day */}
      {/* the negative margin removes the gap left by the page spacing when collapsed, so the tabs move right up */}
      <div className="transition-all duration-300 ease-in-out" style={{ marginTop: kpiOpen ? undefined : '-1rem' }}>
        {/* grid-rows 1fr -> 0fr animates the height smoothly */}
        <div
          className="grid transition-all duration-300 ease-in-out"
          style={{ gridTemplateRows: kpiOpen ? '1fr' : '0fr', opacity: kpiOpen ? 1 : 0 }}
          aria-hidden={!kpiOpen}
        >
          <div className="overflow-hidden min-h-0">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 pb-1">
              <Kpi icon={Clock} label="Planned machine time" value={fmtDur(dayTotals.planned)} sub={`${dayTotals.jobs} jobs in this shift`} />
              <Kpi icon={Timer} label="Actual / expected" value={fmtDur(dayTotals.actual)} sub={`${dayTotals.done} done`} tone="sky" />
              <Kpi icon={Gauge} label="Efficiency" value={`${dayEff.toFixed(0)}%`} sub="planned ÷ actual" tone={dayEff >= 95 ? 'emerald' : 'amber'} />
              <Kpi icon={AlertTriangle} label="Running late" value={dayTotals.delayed} sub="finish after plan" tone="rose" />
              <Kpi icon={Wrench} label="Downtime" value={fmtDur(dayTotals.down)} sub="scheduled + breakdown" tone="amber" />
            </div>
          </div>
        </div>
      </div>

      {/* Tabs + filters on one line (compact, no scrollbar) */}
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-200">
        <div className="flex flex-nowrap">
          {[['day', 'Day plan', CalendarClock], ['jobs', 'Day jobs', ClipboardList], ['week', 'Week', Gauge], ['performance', 'Performance', BarChart3], ['plan', 'Plan a job', Plus]].map(([id, label, Icon]) => (
            <button key={id} onClick={() => setView(id)} className={`flex items-center gap-1 px-2.5 py-2 text-xs whitespace-nowrap border-b-2 -mb-px ${view === id ? 'border-indigo-600 text-indigo-700 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800'}`}><Icon size={13} /> {label}</button>
          ))}
        </div>
        <div className="flex flex-nowrap items-center gap-1.5 py-1">
          <button className="h-7 px-2 text-[11px] rounded-md border border-slate-200 bg-white hover:bg-slate-50" onClick={() => setDayIdx(0)}>Today</button>
          <button
            className={`h-7 px-2 flex items-center gap-1 text-[11px] rounded-md border whitespace-nowrap ${nowOn ? 'border-red-300 bg-red-50 text-red-700 hover:bg-red-100' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
            onClick={toggleNow}
            title={nowOn ? 'Now is ON: the NOW line is shown and entries stop at the current time. Click to turn off.' : 'Now is OFF: no NOW line and no current-time limit. Click to turn on.'}
          >
            <Clock size={12} /> Now {nowOn ? 'ON' : 'OFF'}
          </button>
          <button className="h-7 px-2 flex items-center gap-1 text-[11px] rounded-md border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-50 whitespace-nowrap" onClick={downloadDailyReport} title="Download the Daily Production Report for the selected day (choose Save as PDF)"><Download size={12} /> Report</button>
          <div className="h-7 flex items-center bg-white border border-slate-200 rounded-md">
            <button className="px-1 h-full hover:bg-slate-50 disabled:opacity-30" disabled={dayIdx <= MIN_DAY_IDX} onClick={() => setDayIdx((d) => Math.max(d - 1, MIN_DAY_IDX))}><ChevronLeft size={13} /></button>
            <span className="px-1 text-[11px] font-medium text-slate-700 whitespace-nowrap">{dateLabel(baseDate, dayIdx, false)}</span>
            <button className="px-1 h-full hover:bg-slate-50" onClick={() => setDayIdx((d) => d + 1)}><ChevronRight size={13} /></button>
          </div>
          <button className="h-7 w-7 flex items-center justify-center rounded-md border border-slate-200 bg-white hover:bg-slate-50" onClick={() => { load(); api('/work-orders').then(setWorkOrders).catch(() => {}); }} title="Refresh (schedule and work orders)"><RefreshCw size={12} /></button>
          <button className="h-7 px-2 flex items-center gap-1 text-[11px] rounded-md border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 disabled:opacity-40 whitespace-nowrap" disabled={!queueCount} onClick={resetQueue} title="Delete all jobs that are not finished yet"><Trash2 size={12} /> Reset{queueCount ? ` (${queueCount})` : ''}</button>
        </div>
      </div>

      {view === 'plan' && (
        <div className="grid lg:grid-cols-2 gap-4 items-start">
          {/* Plan a job */}
          {planJobFormFor(false)}

          {/* Downtime */}
          <Section title="Schedule downtime">
            <div className="space-y-2 text-[11px] text-slate-500">
              <div className="grid grid-cols-2 gap-2">
                <label>Machine
                  <SearchSelect value={dt.machineId || machines[0]?.id || ''} onChange={(v) => setDt({ ...dt, machineId: v })} options={machines.map((m) => ({ value: m.id, label: m.name }))} placeholder="Select machine…" />
                </label>
                <label>Date<input type="date" min={baseDate} className={`${inputCls} block w-full`} value={dt.date} onChange={(e) => setDt({ ...dt, date: e.target.value })} /></label>
                <label>From<Time12 className="block" value={dt.start} onChange={(v) => setDt({ ...dt, start: v })} /></label>
                <label>To<Time12 className="block" value={dt.end} onChange={(v) => setDt({ ...dt, end: v })} /></label>
              </div>
              {(() => {
                const place = downtimePlace();
                const viewing = place && place.day === dayIdx && selShift && place.shift.id === selShift.id;
                return place ? (
                  <div className={`rounded-md px-2 py-1.5 text-[11px] ${viewing ? 'bg-slate-50 text-slate-600' : 'bg-amber-50 text-amber-800 border border-amber-200'}`}>
                    On <b>{machineName(Number(dt.machineId || machines[0]?.id))}</b> • falls in <b>{place.text}</b>
                    {!viewing && ' — not the shift open in the Day plan (check AM / PM and the date)'}
                  </div>
                ) : (
                  <div className="rounded-md px-2 py-1.5 text-[11px] bg-amber-50 text-amber-800 border border-amber-200">This time is outside every shift.</div>
                );
              })()}
              <div className="flex gap-1">
                <button onClick={() => setDt({ ...dt, planned: true })} className={`flex-1 h-8 rounded-md border text-[11px] ${dt.planned ? 'bg-amber-50 border-amber-300 text-amber-800 font-medium' : 'border-slate-200'}`}>Scheduled</button>
                <button onClick={() => setDt({ ...dt, planned: false })} className={`flex-1 h-8 rounded-md border text-[11px] ${!dt.planned ? 'bg-rose-50 border-rose-300 text-rose-800 font-medium' : 'border-slate-200'}`}>Breakdown</button>
              </div>
              <div className="flex gap-1">
                <div className="flex-1 min-w-0"><SearchSelect value={dt.reason || downtimeReasons[0] || ''} onChange={(v) => setDt({ ...dt, reason: v })} options={downtimeReasons.map((r) => ({ value: r, label: r }))} placeholder="Reason…" /></div>
                <button type="button" className="h-8 px-2 rounded-md border border-slate-200 text-[11px] text-slate-600 hover:bg-slate-50 whitespace-nowrap" title="Add a new downtime reason to the list" onClick={addReason}><Plus size={12} className="inline" /> Reason</button>
              </div>
              <button className={`${btnPrimary} w-full bg-rose-600 hover:bg-rose-700`} disabled={!machines.length} onClick={addDowntime}><Plus size={14} /> Save downtime</button>
              <p className="text-[10px] text-slate-400">Scheduled downtime blocks the plan. A breakdown blocks the actual lane and moves later jobs.</p>
            </div>
          </Section>
        </div>
      )}

      {view === 'day' && (
        <>
          <div className="space-y-4">
        <Section
          title={`Day plan — ${dateLabel(baseDate, dayIdx)}`}
          right={
            <div className="flex items-center gap-2">
              <button className="h-8 px-3 flex items-center gap-1 text-xs font-medium rounded-md bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm" onClick={() => openPlan()}><Plus size={14} /> Plan job</button>
              {selShift && (
              <div className="flex items-center h-8 bg-white border border-slate-200 rounded-md shadow-sm">
                <button className="h-full px-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 rounded-l-md disabled:opacity-30" disabled={dayIdx <= MIN_DAY_IDX && shifts.findIndex((s) => s.id === selShift.id) === 0} onClick={prevShift} title="Previous shift"><ChevronLeft size={15} /></button>
                <span key={`${dayIdx}-${selShift.id}`} className="px-3 flex items-center gap-1.5 text-xs font-medium text-slate-700 whitespace-nowrap border-x border-slate-100">
                  {toMin(selShift.end) <= toMin(selShift.start) ? <Moon size={13} className="text-indigo-500" /> : <Sun size={13} className="text-amber-500" />}
                  {selShift.name}
                  <span className="text-slate-400 font-normal">{t12(selShift.start)}–{t12(selShift.end)}</span>
                </span>
                <button className="h-full px-2 text-slate-500 hover:bg-slate-50 hover:text-slate-800 rounded-r-md" onClick={nextShift} title="Next shift"><ChevronRight size={15} /></button>
              </div>
              )}
            </div>
          }
        >
          <div className="overflow-x-auto">
            <div className="min-w-[860px] rounded-xl border border-slate-200 bg-[#f4f7fb] overflow-hidden">
              {/* time axis - same grid as the rows below */}
              <div className="grid border-b border-slate-200 bg-white/60" style={GANTT_COLS}>
                <div className="flex items-end pb-1 pl-3 pr-3">
                  <SearchSelect
                    small
                    value={machineFilter}
                    onChange={setMachineFilter}
                    options={[
                      { value: 'ALL', label: `All machines (${machines.length})` },
                      ...machines.map((m) => {
                        const n = dayRows.filter((r) => r.machineId === m.id).length;
                        return { value: m.id, label: `${m.name}${n ? ` • ${n} job${n > 1 ? 's' : ''}` : ''}` };
                      })
                    ]}
                  />
                </div>
                <div className="relative h-11">
                  {selShift && <div className="absolute top-0 left-0 right-0 h-5 flex items-center justify-center text-[11px] font-semibold text-slate-600 bg-blue-100">{selShift.name} • {t12(selShift.start)}–{t12(selShift.end)}</div>}
                  {ticks.map((t) => (
                    <div key={t} className="absolute bottom-0 text-[10px] text-slate-500" style={{ left: `${pct(dayIdx * DAY + t)}%`, transform: t === gStart ? 'none' : t === gEnd ? 'translateX(-100%)' : 'translateX(-50%)' }}>{hourLabel(t)}</div>
                  ))}
                  {nowOn && nowAbs > winS && nowAbs < winE && <div className="absolute -bottom-0.5 z-20 -translate-x-1/2 px-1.5 py-px rounded bg-red-600 text-white text-[9px] font-bold" style={{ left: `${pct(nowAbs)}%` }}>NOW</div>}
                </div>
              </div>
              {loading && Array.from({ length: 5 }, (_, i) => (
                <div key={`sk${i}`} className="mt-3 border border-slate-200 rounded-lg overflow-hidden">
                  <div className="flex items-center justify-between bg-slate-50 px-3 py-1.5 border-b border-slate-200"><Skel className="h-3 w-40" /><Skel className="h-4 w-24" /></div>
                  <div className="grid" style={GANTT_COLS}><div className="px-3 py-2"><Skel className="h-3 w-28" /></div><div className="py-2 pr-2"><Skel className="h-4 w-2/3" /></div></div>
                </div>
              ))}
              {!loading && !shownMachines.length && (
                <div className="mt-3 text-xs text-slate-400 border border-dashed border-slate-200 rounded-lg px-4 py-6 text-center">No machines found. Add machines in <b>Workstations</b> first.</div>
              )}
              {[...shownMachines].sort((a, b) => (dayRows.some((r) => r.machineId === b.id) ? 1 : 0) - (dayRows.some((r) => r.machineId === a.id) ? 1 : 0)).map((m) => (
                (() => {
                  const mine = dayRows.filter((r) => r.machineId === m.id);
                  const gapOf = (h) => (h.a && h.a.workedN && h.a.segs.length > h.a.workedN ? [h.a.segs[h.a.workedN - 1].e, h.a.segs[h.a.workedN].s] : null);
                  // the job an urgent job put on hold: a HOLD job, or a job whose gap the urgent job sits in; the nearest one wins
                  const restStartOf = (h) => (h.a.workedN && h.a.segs[h.a.workedN] ? h.a.segs[h.a.workedN].s : h.a.start);
                  const heldOf = (u) => {
                    if (!u.isUrgent || !u.a) return null;
                    const cands = mine.filter((h) => h.id !== u.id && !h.isUrgent && h.a && (h.status === 'HOLD' || (gapOf(h) && u.a.start < gapOf(h)[1] && u.a.end > gapOf(h)[0])));
                    return cands.sort((a, b) => Math.abs(restStartOf(a) - u.a.end) - Math.abs(restStartOf(b) - u.a.end))[0] || null;
                  };
                  const merged = new Set(mine.filter((u) => heldOf(u)).map((u) => u.id));
                  // machine state: maintenance (scheduled downtime now) > on hold > running > idle
                  const mAll = rows.filter((r) => r.machineId === m.id);
                  const maint = downtimes.some((d) => d.machineId === m.id && d.planned && absOf(baseDate, d.startAt) <= nowAbs && nowAbs < absOf(baseDate, d.endAt));
                  const state = maint ? { t: 'Maintenance', c: 'bg-slate-400', x: 'text-slate-600' }
                    : mAll.some((r) => r.status === 'HOLD') ? { t: 'On Hold', c: 'bg-amber-500', x: 'text-amber-600' }
                    : mAll.some((r) => r.status === 'RUNNING') ? { t: 'Running', c: 'bg-emerald-500', x: 'text-emerald-600' }
                    : { t: mine.length ? 'Scheduled' : 'Free', c: mine.length ? 'bg-blue-400' : 'bg-slate-300', x: mine.length ? 'text-blue-600' : 'text-slate-400' };
                  return (
                    <div key={m.id} className="border-b border-slate-200 last:border-b-0 grid" style={{ gridTemplateColumns: '170px 50px minmax(0, 1fr)' }}>
                      <div className="pl-3 pr-2 py-2.5 min-w-0">
                        <div className="text-sm font-bold text-slate-800 truncate" title={m.name}>{m.name}</div>
                        <div className={`text-[11px] font-medium flex items-center gap-1.5 ${state.x}`}><i className={`inline-block w-2 h-2 rounded-full ${state.c}`} />{state.t}{mine.length ? <span className="text-slate-400"> • {mine.length} job{mine.length > 1 ? 's' : ''}</span> : ''}</div>
                        <div className="text-[10px] text-slate-500 truncate" title={m.type}><Users size={9} className="inline mr-1 -mt-0.5" />{operatorsLabel(m.id)}</div>
                        <div className="mt-1 flex gap-1">
                          <button className="h-5 px-1.5 flex items-center gap-0.5 text-[10px] rounded border border-indigo-200 bg-white text-indigo-600 hover:bg-indigo-50" onClick={() => openPlan(m.id)} title={`Plan a job on ${m.name}`}><Plus size={10} /> Plan</button>
                          <button className="h-5 w-5 flex items-center justify-center rounded border border-slate-200 bg-white text-slate-500 hover:text-indigo-600 hover:border-indigo-200 hover:bg-indigo-50" onClick={() => setPerfMachineId(m.id)} title={`Shift-wise operator details on ${m.name}`}><Settings size={10} /></button>
                        </div>
                      </div>
                      <div className="flex flex-col text-[11px] text-slate-500 text-right pr-2">
                        <div className="flex-1 min-h-[40px] flex items-center justify-end">Plan</div>
                        <div className="flex-1 min-h-[40px] flex items-center justify-end">Actual</div>
                      </div>
                      <div className="min-w-0 border-l border-slate-200">
                        <div className="relative h-10">
                          {trackBackground(m.id, 'plan')}
                          {mine.map((r) => <div key={r.id}>{barsFor(r, 'plan')}</div>)}
                        </div>
                        <div className="relative h-10">
                          {trackBackground(m.id)}
                          {mine.map((r) => <div key={r.id}>{holdGap(r)}{barsFor(r, 'actual', merged.has(r.id))}{doneDowntime(r)}</div>)}
                        </div>
                      </div>
                    </div>
                  );
                })()
              ))}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-2.5 border-t border-slate-200 bg-white text-[11px] text-slate-600">
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.planBg, border: `1px solid ${TL.plan}` }} />Planned</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.done }} />Actual (completed / running)</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.doneBg, border: `1.5px dashed ${TL.done}` }} />Expected (remaining)</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.holdBg, border: `1.5px solid ${TL.hold}` }} />Hold</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.urgent }} />Urgent</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ background: TL.lateBg, border: `1.5px dashed ${TL.late}` }} />Late (ends after plan)</span>
                <span className="flex items-center gap-1"><i className="inline-block w-4 h-2.5 rounded-sm" style={{ backgroundImage: 'repeating-linear-gradient(135deg,#cbd5e1 0 3px,transparent 3px 6px)', border: '1px solid #94a3b8' }} />Downtime</span>
              </div>
            </div>
          </div>
        </Section>
          </div>

        </>
      )}

      {view === 'jobs' && (
        <>
      {/* Day list */}
      <Section title={`Jobs on ${dateLabel(baseDate, dayIdx)}${selShift ? ` — ${selShift.name}` : ''}`} hint="per machine, in running order">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200">
                {['Job', 'Operator', 'Qty', 'Planned', 'Plan slot', 'Actual slot', 'Delay', 'Status', ''].map((h) => <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 6 }, (_, i) => (
                <tr key={`sk${i}`} className="border-b border-slate-100">
                  {[40, 24, 8, 16, 28, 28, 14, 14, 6].map((w, c) => <td key={c} className="py-3 pr-3"><Skel className="h-3" style={{ width: `${w * 2}%`, maxWidth: '100%' }} /></td>)}
                </tr>
              ))}
              {!loading && shownMachines.map((m) => {
                const mine = dayRows.filter((r) => r.machineId === m.id);
                const dts = downtimes.filter((d) => d.machineId === m.id && absOf(baseDate, d.endAt) > winS && absOf(baseDate, d.startAt) < winE);
                return (
                  <React.Fragment key={m.id}>
                    <tr className="bg-slate-50"><td colSpan={9} className="py-1.5 px-2 font-semibold text-slate-700">{m.name} <span className="font-normal text-slate-400">• {m.type} • {operatorsLabel(m.id)}</span></td></tr>
                    {!mine.length && !dts.length && <tr><td colSpan={9} className="py-2 px-2 text-slate-400">Free all day</td></tr>}
                    {mine.map((r) => (
                      <tr key={r.id} onClick={() => setSelectedId(r.id)} className={`border-b border-slate-100 cursor-pointer hover:bg-slate-50 ${selectedId === r.id ? 'bg-indigo-50/60' : ''}`}>
                        <td className="py-2 pr-3 whitespace-nowrap"><i className="inline-block w-2 h-2 rounded-sm mr-1.5" style={{ background: colorOf(r) }} /><b className="text-slate-800">{r.part}</b> <span className="text-slate-500">{r.operation}</span>{(r.woNumber || r.partName) && <div className="text-[10px] text-slate-400 ml-3.5">{[r.woNumber, r.partName].filter(Boolean).join(' • ')}</div>}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{opName(operatorOf(r)) || <span className="text-slate-400">Unassigned</span>}</td>
                        <td className="py-2 pr-3">{r.qty}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.planned)}<div className="text-[10px] text-slate-400">{r.qty} × {r.cycleMin}m{r.setupMin > 0 ? ` + ${r.setupMin}m` : ''}</div></td>
                        <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{stamp(r.p.start)} → {stamp(r.p.end)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{stamp(r.a.start)} → {stamp(r.a.end)}{r.shifted > 0 && <div className="text-[10px] text-amber-600">moved +{fmtDur(r.shifted)}</div>}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{r.delay > 0 ? <span className="text-rose-600 font-medium">+{fmtDur(r.delay)}</span> : <span className="text-emerald-600">On time</span>}</td>
                        <td className="py-2 pr-3"><span className={`px-1.5 py-0.5 rounded border text-[10px] ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                        <td className="py-2 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          {r.status === 'PENDING' && <button className="p-1 text-slate-400 hover:text-blue-600" title="Start" onClick={() => patchJob(r.id, { status: 'RUNNING' })}><Play size={14} /></button>}
                          {r.status !== 'DONE' && <button className="p-1 text-slate-400 hover:text-emerald-600" title="Complete — enter actual time" onClick={() => setSelectedId(r.id)}><Check size={14} /></button>}
                        </td>
                      </tr>
                    ))}
                    {dts.map((d) => (
                      <tr key={`dt${d.id}`} className="border-b border-slate-100">
                        <td colSpan={9} className={`py-1.5 px-2 text-[11px] ${d.planned ? 'text-amber-700 bg-amber-50/50' : 'text-rose-700 bg-rose-50/50'}`}>
                          <Wrench size={11} className="inline mr-1" />{d.planned ? 'Scheduled downtime' : 'Breakdown'} • {dt12(d.startAt)} → {dt12(d.endAt)} • {d.reason}
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>
        </>
      )}

      {view === 'week' && (
      <Section title="Machine availability — week" hint="click a day to open its plan">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-separate border-spacing-1">
            <thead>
              <tr>
                <th className="text-left font-medium text-slate-500 w-36">Machine</th>
                {Array.from({ length: 7 }, (_, i) => weekStart + i).map((d) => (
                  <th key={d} className={`font-medium text-[11px] py-1 rounded ${d === dayIdx ? 'text-indigo-700 bg-indigo-50' : 'text-slate-500'}`}>{dateLabel(baseDate, d, false)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading && Array.from({ length: 8 }, (_, i) => (
                <tr key={`sk${i}`}>
                  <td className="py-1 pr-2"><Skel className="h-3 w-24" /></td>
                  {Array.from({ length: 7 }, (_, c) => <td key={c} className="py-1"><Skel className="h-7" /></td>)}
                </tr>
              ))}
              {machines.map((m) => (
                <tr key={m.id}>
                  <td className="py-1 pr-2 font-medium text-slate-700">{m.name}<div className="text-[10px] font-normal text-slate-400">{m.type}</div></td>
                  {Array.from({ length: 7 }, (_, i) => weekStart + i).map((d) => {
                    const c = weekCell(m.id, d);
                    return (
                      <td key={d} onClick={() => setDayIdx(d)} className={`text-center rounded-md cursor-pointer py-1.5 ${cellTone(c.util)} ${d === dayIdx ? 'ring-2 ring-indigo-500' : ''}`} title={`${fmtDur(c.used)} planned of ${fmtDur(capacity)} available`}>
                        {c.util > 0 ? `${Math.round(c.util)}%` : 'Free'}
                        {c.down && <span className="ml-1 text-[9px]">⚠</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex gap-3 mt-2 text-[10px] text-slate-500">
          <span><i className="inline-block w-2.5 h-2.5 rounded-sm bg-slate-100 mr-1" />Free</span>
          <span><i className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-200 mr-1" />Light</span>
          <span><i className="inline-block w-2.5 h-2.5 rounded-sm bg-emerald-400 mr-1" />Busy</span>
          <span><i className="inline-block w-2.5 h-2.5 rounded-sm bg-amber-300 mr-1" />Full</span>
          <span><i className="inline-block w-2.5 h-2.5 rounded-sm bg-rose-300 mr-1" />Overloaded</span>
          <span>⚠ downtime</span>
        </div>
      </Section>
      )}

      {view === 'performance' && (
        <ProductionPerformance rows={rows} downtimes={downtimes} shifts={shifts} machines={machines} operators={operators} baseDate={baseDate} nowAbs={nowAbs} dayIdx={dayIdx} operatorOf={operatorOf} shiftLogs={shiftLogs} />
      )}

      <div>
        <button className={btnGhost} onClick={() => setShowMore((v) => !v)}>{showMore ? 'Hide' : 'Show'} shifts &amp; operators, outsourced jobs, downtime log and reports</button>
        {showMore && (
          <div className="mt-3">
      <div className="bg-white border border-slate-200 rounded-xl">
        <div className="flex flex-wrap gap-1 px-3 pt-2 border-b border-slate-100">
          {[['shifts', 'Shifts & Operators', Users], ['outsource', 'Outsourced Ops', Truck], ['downtime', 'Downtime Log', Wrench], ['reports', 'Reports', BarChart3]].map(([id, label, Icon]) => (
            <button key={id} onClick={() => setTab(id)} className={`flex items-center gap-1.5 px-3 py-2 text-xs border-b-2 -mb-px ${tab === id ? 'border-indigo-600 text-indigo-700 font-medium' : 'border-transparent text-slate-500 hover:text-slate-800'}`}><Icon size={14} /> {label}</button>
          ))}
        </div>
        <div className="p-4">
          {tab === 'shifts' && (
            <div className="space-y-4">
              {shifts.map((s) => {
                const d = { ...s, ...(shiftDraft[s.id] || {}) };
                const dirty = !!shiftDraft[s.id];
                const set = (patch) => setShiftDraft({ ...shiftDraft, [s.id]: { ...(shiftDraft[s.id] || {}), ...patch } });
                return (
                  <div key={s.id} className="border border-slate-200 rounded-lg p-3">
                    <div className="flex flex-wrap items-end gap-3 mb-3">
                      <div className="text-sm font-medium text-slate-800 w-36">{s.name}</div>
                      <label className="text-[11px] text-slate-500">Start<Time12 className="block" value={d.start} onChange={(v) => set({ start: v })} /></label>
                      <label className="text-[11px] text-slate-500">End<Time12 className="block" value={d.end} onChange={(v) => set({ end: v })} /></label>
                      
                      
                      <div className="text-xs text-slate-500 pb-1.5">Working: <b className="text-slate-800">{fmtDur(shWork(d))}</b></div>
                      {dirty && (
                        <div className="flex gap-1 pb-0.5">
                          <button className={btnPrimary} onClick={() => run(async () => { await api(`/shifts/${s.id}`, { method: 'PUT', body: { start: d.start, end: d.end, breakStart: '', breakEnd: '' } }); setShiftDraft((p) => { const n = { ...p }; delete n[s.id]; return n; }); }, 'Shift saved')}>Save</button>
                          <button className={btnGhost} onClick={() => setShiftDraft((p) => { const n = { ...p }; delete n[s.id]; return n; })}><X size={13} /></button>
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
                      {machines.map((m) => (
                        <label key={m.id} className="text-[11px] text-slate-500">{m.name} operator
                          <SearchSelect value={s.operators?.[m.id] ?? ''} onChange={(v) => run(() => api(`/shifts/${s.id}/operators`, { method: 'PUT', body: { machineId: m.id, userId: v ? Number(v) : null } }))} options={[{ value: '', label: 'Unassigned' }, ...operators.map((o) => ({ value: o.id, label: o.name }))]} placeholder="Unassigned" />
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
              <p className="text-[11px] text-slate-400">Machines run 24 hours with no breaks. Changing shift timings re-plans every machine. A shift ending earlier than it starts runs past midnight.</p>
            </div>
          )}

          {tab === 'outsource' && (
            <div className="space-y-3">
              {!outsourced.length && <p className="text-xs text-slate-400">No vendor jobs yet. Pick an outsourced setup in “Plan a job” to track it here.</p>}
              {outsourced.map((o) => {
                const overdue = o.stage < OUTSOURCE_STAGES.length - 2 && o.dueDate && new Date(`${o.dueDate}T23:59:59`) < new Date();
                return (
                  <div key={o.id} className="border border-slate-200 rounded-lg p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <div className="text-xs"><b className="text-slate-800">{o.part} — {o.operation}</b><span className="text-slate-500"> • {o.vendor || 'Vendor not set'} • Qty {o.qty}</span></div>
                      <div className="flex items-center gap-2 text-[11px]">
                        {o.dueDate && <span className={overdue ? 'text-rose-600 font-medium' : 'text-slate-500'}>Due {new Date(`${o.dueDate}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}{overdue ? ' (overdue)' : ''}</span>}
                        <button disabled={o.stage === 0} onClick={() => patchJob(o.id, { stage: o.stage - 1 })} className={btnGhost}>Back</button>
                        <button disabled={o.stage === OUTSOURCE_STAGES.length - 1} onClick={() => patchJob(o.id, { stage: o.stage + 1, status: o.stage + 1 === OUTSOURCE_STAGES.length - 1 ? 'DONE' : 'RUNNING' })} className={btnPrimary}>Next stage</button>
                        <button onClick={() => removeJob(o.id)} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 size={14} /></button>
                      </div>
                    </div>
                    <div className="flex items-center">
                      {OUTSOURCE_STAGES.map((st, i) => (
                        <React.Fragment key={st}>
                          <div className="flex flex-col items-center w-24">
                            <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] ${i < o.stage ? 'bg-emerald-500 text-white' : i === o.stage ? 'bg-indigo-600 text-white ring-4 ring-indigo-100' : 'bg-slate-200 text-slate-500'}`}>{i < o.stage ? <CheckCircle2 size={14} /> : i + 1}</div>
                            <div className={`text-[10px] mt-1 text-center ${i === o.stage ? 'text-indigo-700 font-medium' : 'text-slate-500'}`}>{st}</div>
                          </div>
                          {i < OUTSOURCE_STAGES.length - 1 && <div className={`flex-1 h-0.5 -mt-4 ${i < o.stage ? 'bg-emerald-400' : 'bg-slate-200'}`} />}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'downtime' && (
            <table className="w-full text-xs">
              <thead><tr className="text-left text-slate-500 border-b border-slate-200">{['Machine', 'Type', 'From', 'To', 'Duration', 'Reason', ''].map((h) => <th key={h} className="py-2 pr-3 font-medium">{h}</th>)}</tr></thead>
              <tbody>
                {downtimes.map((d) => (
                  <tr key={d.id} className="border-b border-slate-100">
                    <td className="py-2 pr-3 font-medium">{machineName(d.machineId)}</td>
                    <td className="py-2 pr-3"><span className={`px-1.5 py-0.5 rounded border text-[10px] ${d.planned ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-rose-50 border-rose-200 text-rose-700'}`}>{d.planned ? 'Scheduled' : 'Breakdown'}</span></td>
                    <td className="py-2 pr-3">{d.startAt}</td>
                    <td className="py-2 pr-3">{d.endAt}</td>
                    <td className="py-2 pr-3 text-rose-600">{fmtDur(absOf(baseDate, d.endAt) - absOf(baseDate, d.startAt))}</td>
                    <td className="py-2 pr-3">{d.reason}</td>
                    <td className="py-2"><button onClick={() => run(() => api(`/downtime/${d.id}`, { method: 'DELETE' }), 'Downtime removed')} className="p-1 text-slate-400 hover:text-rose-600"><Trash2 size={14} /></button></td>
                  </tr>
                ))}
                {!downtimes.length && <tr><td colSpan={7} className="py-6 text-center text-slate-400">No downtime logged</td></tr>}
              </tbody>
            </table>
          )}

          {tab === 'reports' && (
            <div className="grid lg:grid-cols-2 gap-5">
              <div>
                <div className="text-xs font-medium text-slate-800 mb-2">Machine-wise performance</div>
                <table className="w-full text-xs">
                  <thead><tr className="text-left text-slate-500 border-b border-slate-200">{['Machine', 'Planned', 'Actual', 'Efficiency', 'Downtime', 'Delay'].map((h) => <th key={h} className="py-1.5 pr-2 font-medium">{h}</th>)}</tr></thead>
                  <tbody>
                    {machineReport.map((m) => (
                      <tr key={m.id} className="border-b border-slate-100">
                        <td className="py-2 pr-2 font-medium">{m.name}</td>
                        <td className="py-2 pr-2">{fmtDur(m.planned)}</td>
                        <td className="py-2 pr-2">{fmtDur(m.act)}</td>
                        <td className="py-2 pr-2">{m.eff.toFixed(0)}%</td>
                        <td className="py-2 pr-2">{fmtDur(m.dt)}</td>
                        <td className={`py-2 pr-2 ${m.delay > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>{m.delay > 0 ? `+${fmtDur(m.delay)}` : 'On time'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div>
                <div className="text-xs font-medium text-slate-800 mb-2">Shift-wise machine hours</div>
                <div className="space-y-3">
                  {shiftReport.map((s) => (
                    <div key={s.id}>
                      <div className="flex justify-between text-xs mb-1"><span className="font-medium text-slate-700">{s.name}</span><span className="text-slate-500">{fmtDur(s.run)} run • {fmtDur(s.perDay)}/machine/day</span></div>
                      <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden"><div className="h-full bg-indigo-500" style={{ width: `${(s.run / maxRun) * 100}%` }} /></div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="lg:col-span-2">
                <div className="text-xs font-medium text-slate-800 mb-2">Operation-wise delay</div>
                <table className="w-full text-xs">
                  <thead><tr className="text-left text-slate-500 border-b border-slate-200">{['Part', 'Operation', 'Machine', 'Planned', 'Actual', 'Extra time', 'Finish delay', 'Status'].map((h) => <th key={h} className="py-1.5 pr-2 font-medium">{h}</th>)}</tr></thead>
                  <tbody>
                    {[...rows].sort((a, b) => b.delay - a.delay).map((r) => (
                      <tr key={r.id} className="border-b border-slate-100">
                        <td className="py-2 pr-2 font-medium">{r.part}</td>
                        <td className="py-2 pr-2">{r.operation}</td>
                        <td className="py-2 pr-2">{machineName(r.machineId)}</td>
                        <td className="py-2 pr-2">{fmtDur(r.planned)}</td>
                        <td className="py-2 pr-2">{fmtDur(r.actualDur)}</td>
                        <td className={`py-2 pr-2 ${r.actualDur > r.planned ? 'text-amber-600' : 'text-slate-400'}`}>{r.actualDur > r.planned ? `+${fmtDur(r.actualDur - r.planned)}` : '—'}</td>
                        <td className={`py-2 pr-2 ${r.delay > 0 ? 'text-rose-600 font-medium' : 'text-emerald-600'}`}>{r.delay > 0 ? `+${fmtDur(r.delay)}` : 'On time'}</td>
                        <td className="py-2 pr-2"><span className={`px-1.5 py-0.5 rounded border text-[10px] ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span></td>
                      </tr>
                    ))}
                    {!rows.length && <tr><td colSpan={8} className="py-6 text-center text-slate-400">No jobs scheduled yet</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
          </div>
        )}
      </div>
      {/* "+ Plan job" pop-up: the same Plan a job form, opened from the Day plan */}
      {planOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 overflow-y-auto" onClick={closePlan}>
          <div className="relative w-full max-w-[1320px] my-6" onClick={(e) => e.stopPropagation()}>
            <button className="absolute right-3 top-2 z-10 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" onClick={closePlan} title="Close"><X size={18} /></button>
            {presetMachineId && <div className="mb-2 text-xs text-white/90">Planning on <b>{machineName(presetMachineId)}</b></div>}
            <div className="shadow-2xl rounded-xl">{planJobFormFor(true)}</div>
          </div>
        </div>
      )}
      {/* Machine settings: shift-wise operator details of one machine for the day being viewed */}
      {perfMachineId != null && (() => {
        const m = machines.find((x) => x.id === perfMachineId);
        const mRows = rows.filter((r) => r.machineId === perfMachineId);
        // Every piece of work on this machine that belongs to a shift of this day (a night shift belongs to the day it starts,
        // even when the job ends after midnight): one line per recorded shift, or per finished job without shift entries.
        const dayS = dayIdx * DAY;
        const inDay = (s) => { const w = shiftWindowOf(s); return w && w.ws >= dayS && w.ws < dayS + DAY ? w : null; };
        const work = [];
        mRows.forEach((r) => {
          const logs = shiftLogs.filter((l) => l.jobId === r.id);
          if (logs.length) {
            const done = r.status === 'DONE';
            const logged = logs.reduce((t, l) => t + l.minutes, 0) || 1;
            const ratio = done ? (r.planned || 0) / logged : Math.min(1, (r.planned || 0) / logged);
            logs.forEach((l, i) => {
              const s = absOf(baseDate, l.startAt);
              const w = inDay(s);
              if (!w) return;
              const last = done && i === logs.length - 1;
              work.push({ key: `l${l.id}`, r, s, e: absOf(baseDate, l.endAt), mins: l.minutes, planned: l.minutes * ratio, opId: l.operatorId, shift: shifts.find((x) => x.id === l.shiftId) || w.shift, qty: last ? Number(r.qty) || 0 : 0, done: last });
            });
          } else if (r.status === 'DONE' && r.actualStart && r.actualEnd) {
            const s = absOf(baseDate, r.actualStart);
            const w = inDay(s);
            if (!w) return;
            const e = absOf(baseDate, r.actualEnd);
            work.push({ key: `j${r.id}`, r, s, e, mins: r.actualMin != null ? Number(r.actualMin) : e - s, planned: r.planned || 0, opId: operatorOf(r), shift: w.shift, qty: Number(r.qty) || 0, done: true });
          }
        });
        work.sort((a, b) => a.s - b.s);
        // summary: one row per operator per shift
        const groups = new Map();
        work.forEach((w) => {
          const k = `${w.opId || 0}|${w.shift?.id || 0}`;
          if (!groups.has(k)) groups.set(k, { k, name: opName(w.opId) || 'Unassigned', shiftName: w.shift?.name || '—', jobs: 0, parts: 0, qty: 0, planned: 0, actual: 0, extra: 0 });
          const g = groups.get(k);
          g.jobs += w.done ? 1 : 0;
          g.parts += w.done ? 0 : 1;
          g.qty += w.qty;
          g.planned += w.planned;
          g.actual += w.mins;
          g.extra += Math.max(w.mins - w.planned, 0);
        });
        const summary = [...groups.values()].map((g) => ({ ...g, eff: g.actual > 0 ? (g.planned / g.actual) * 100 : null }));
        // machine downtime in each shift of this day
        const dtByShift = shifts.map((sh) => {
          const ws = dayS + toMin(sh.start);
          const we = Math.min(dayS + shEnd(sh), nowAbs);
          const min = we > ws ? downtimes.filter((d) => d.machineId === perfMachineId).reduce((t, d) => t + Math.max(Math.min(we, absOf(baseDate, d.endAt)) - Math.max(ws, absOf(baseDate, d.startAt)), 0), 0) : 0;
          return { name: sh.name, min };
        });
        const effTone = (v) => (v == null ? 'text-slate-400' : v >= 100 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : v >= 85 ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-rose-50 text-rose-700 border-rose-200');
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => setPerfMachineId(null)}>
            <div className="bg-white rounded-xl shadow-2xl w-full max-w-3xl max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start justify-between gap-3 px-5 py-3 border-b border-slate-100">
                <div>
                  <div className="text-sm font-semibold text-slate-800 flex items-center gap-1.5"><Settings size={14} className="text-indigo-600" /> {m?.name || 'Machine'}</div>
                  <div className="text-[11px] text-slate-500">Shift-wise operator details • {dateLabel(baseDate, dayIdx)}</div>
                </div>
                <button className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" onClick={() => setPerfMachineId(null)} title="Close"><X size={18} /></button>
              </div>
              <div className="p-5">
                <div className="text-[11px] font-semibold text-slate-700 mb-1">Operators by shift</div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-200">
                      {['Operator', 'Shift', 'Jobs', 'Qty', 'Planned', 'Actual', 'Efficiency', 'Extra time'].map((h) => <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {summary.map((r) => (
                      <tr key={r.k} className="border-b border-slate-100">
                        <td className="py-2 pr-3 font-medium text-slate-800 whitespace-nowrap"><Users size={12} className="inline mr-1 text-slate-400" />{r.name}</td>
                        <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{r.shiftName}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{r.jobs}{r.parts > 0 && <span className="ml-1 text-[10px] text-indigo-600">+{r.parts} shift part{r.parts > 1 ? 's' : ''}</span>}</td>
                        <td className="py-2 pr-3">{r.qty}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.planned)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(r.actual)}</td>
                        <td className="py-2 pr-3">{r.eff == null ? <span className="text-slate-300">—</span> : <span className={`px-1.5 py-0.5 rounded border font-semibold ${effTone(r.eff)}`}>{r.eff.toFixed(0)}%</span>}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{r.extra > 0.5 ? <span className="text-amber-700">{fmtDur(r.extra)}</span> : <span className="text-slate-300">—</span>}</td>
                      </tr>
                    ))}
                    {!summary.length && <tr><td colSpan={8} className="py-6 text-center text-slate-400">No work recorded on this machine for this day</td></tr>}
                  </tbody>
                </table>

                <div className="text-[11px] font-semibold text-slate-700 mt-5 mb-1">Work done — which part, by whom</div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-slate-500 border-b border-slate-200">
                      {['Part / operation', 'Operator', 'Shift', 'Time', 'Worked', 'Qty', 'Status'].map((h) => <th key={h} className="py-2 pr-3 font-medium whitespace-nowrap">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {work.map((w) => (
                      <tr key={w.key} className="border-b border-slate-100 cursor-pointer hover:bg-slate-50" onClick={() => { setPerfMachineId(null); setSelectedId(w.r.id); }} title="Open this job">
                        <td className="py-2 pr-3">
                          <i className="inline-block w-2 h-2 rounded-sm mr-1.5" style={{ background: colorOf(w.r) }} />
                          <b className="text-slate-800">{w.r.part}</b> <span className="text-slate-500">{w.r.operation}</span>
                          {(w.r.woNumber || w.r.partName) && <div className="text-[10px] text-slate-400 ml-3.5">{[w.r.woNumber, w.r.partName].filter(Boolean).join(' • ')}</div>}
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">{opName(w.opId) || <span className="text-slate-400">Unassigned</span>}</td>
                        <td className="py-2 pr-3 whitespace-nowrap text-slate-600">{w.shift?.name || '—'}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{stamp(w.s)} → {stamp(w.e)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDur(w.mins)}</td>
                        <td className="py-2 pr-3">{w.qty || <span className="text-slate-300">—</span>}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{w.done ? <span className="px-1.5 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-200">Done</span> : <span className="px-1.5 py-0.5 rounded border bg-indigo-50 text-indigo-700 border-indigo-200">Shift part</span>}</td>
                      </tr>
                    ))}
                    {!work.length && <tr><td colSpan={7} className="py-4 text-center text-slate-400">—</td></tr>}
                  </tbody>
                </table>
                <div className="mt-3 text-[11px] text-slate-500">Machine downtime: {dtByShift.map((d) => `${d.name} ${fmtDur(d.min)}`).join(' • ')}</div>
                <div className="mt-3 text-[10px] text-slate-400">Counts jobs marked Done and shifts saved with "Complete this shift" on this machine. The Performance tab shows all machines and longer periods.</div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Job popup: opens when a job is clicked, closes with X, Esc or a click outside */}
      {sel && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={closeJob}>
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3 px-5 py-3 border-b border-slate-100">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-800 truncate">
                  {sel.isUrgent && <span className="mr-1.5 px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold align-middle">URGENT</span>}
                  {sel.part} · {sel.operation}
                </div>
                <div className="text-[11px] text-slate-500 truncate">{machineName(sel.machineId)}{sel.woNumber ? ` • ${sel.woNumber}` : ''}{sel.partName ? ` • ${sel.partName}` : ''}</div>
              </div>
              <div className="flex items-center gap-1">
                {sel.status !== 'DONE' && <button className="p-1 rounded-md text-slate-400 hover:text-indigo-600 hover:bg-slate-100" onClick={() => openEdit(sel)} title="Edit planned job"><Pencil size={16} /></button>}
                <button className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" onClick={closeJob} title="Close"><X size={18} /></button>
              </div>
            </div>
            <div className="p-5">
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-slate-50 rounded-md p-2"><div className="text-[10px] text-slate-500">Planned</div><b>{stamp(sel.p.start)} → {stamp(sel.p.end)}</b><div className="text-slate-500">{sel.qty} × {sel.cycleMin}m{sel.setupMin > 0 ? ` + ${sel.setupMin}m` : ''} = {fmtDur(sel.planned)}</div></div>
                  <div className="bg-slate-50 rounded-md p-2"><div className="text-[10px] text-slate-500">{sel.status === 'PENDING' ? 'Expected' : 'Actual'}</div><b>{stamp(sel.a.start)} → {stamp(sel.a.end)}</b><div className={sel.delay > 0 ? 'text-rose-600' : 'text-emerald-600'}>{sel.delay > 0 ? `+${fmtDur(sel.delay)} late` : 'On time'}</div></div>
                </div>
                {(() => {
                  const why = delayReasons(sel);
                  return why.length ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-md p-2 text-amber-800 space-y-0.5">
                      <div className="font-medium">Why is it later than planned?</div>
                      {why.map((t, i) => <div key={i}>• {t}</div>)}
                    </div>
                  ) : null;
                })()}
                <div className="flex gap-1">
                  {['PENDING', 'RUNNING', 'DONE'].map((s) => (
                    <button key={s} onClick={() => patchJob(sel.id, s === 'DONE' ? { status: s, ...doneFields(sel) } : { status: s, ...(sel.status === 'DONE' ? { actualStart: null, actualEnd: null, actualOperatorId: null } : {}) })} className={`flex-1 h-8 rounded-md border text-[11px] ${sel.status === s ? STATUS_STYLE[s] + ' font-medium' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}>{STATUS_LABEL[s]}</button>
                  ))}
                </div>
                {sel.status === 'HOLD' && (
                  <div className="bg-amber-50 border border-amber-200 rounded-md p-2 text-amber-800">
                    ⏸ <b>On hold</b> — it already ran <b>{fmtDur(sel.workedMin || 0)}</b>. The rest ({fmtDur(Math.max(sel.actualDur - (sel.workedMin || 0), 0))}) runs after the jobs in front of it.
                  </div>
                )}
                {sel.status !== 'DONE' && (
                  <div className="flex flex-wrap gap-2">
                    {sel.status === 'HOLD' ? (
                      <button className={`${btnPrimary} flex-1`} onClick={() => resumeJob(sel)}><Play size={13} /> Resume</button>
                    ) : (
                      <button className={`${btnGhost} flex-1 border-amber-300 text-amber-700 hover:bg-amber-50`} onClick={() => holdJob(sel)}>⏸ Hold</button>
                    )}
                    <button className="h-8 px-3 text-xs rounded-md bg-rose-600 text-white hover:bg-rose-700 flex items-center justify-center gap-1 flex-[2]" onClick={() => holdAndAddUrgent(sel)}>
                      ⚡ {sel.status === 'HOLD' ? 'Add urgent job' : 'Hold & add urgent job'}
                    </button>
                    {shiftPart(sel) && (
                      <button
                        type="button"
                        className="h-8 px-3 text-xs rounded-md border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 flex items-center justify-center gap-1 flex-1"
                        title="Add downtime for this shift (from – to)"
                        onClick={() => { setShiftOpen(true); setF({ dtOpen: true, dtModal: true }); }}
                      >
                        <Plus size={12} /> Add downtime
                      </button>
                    )}
                  </div>
                )}
                {sel.status !== 'DONE' && (() => {
                  const part = shiftPart(sel);
                  const mine = shiftLogs.filter((l) => l.jobId === sel.id);
                  const recorded = part && mine.some((l) => absOf(baseDate, l.startAt) < winE && absOf(baseDate, l.endAt) > winS);
                  return (
                    <div className="border border-indigo-200 bg-indigo-50/40 rounded-md p-2 space-y-2">
                      <div className="font-medium text-slate-700">Only this shift done? <span className="font-normal text-slate-400">— job continues in the next shift</span></div>
                      {mine.length > 0 && (
                        <div className="text-[10px] text-slate-600 space-y-0.5">
                          {mine.map((l) => <div key={l.id} className="flex items-start gap-1.5"><button className="text-rose-500 hover:text-rose-700 shrink-0" title="Delete this shift entry (the plan stays)" onClick={() => { if (window.confirm('Delete this shift entry? The planned timeline is not changed.')) run(() => api(`/jobs/${sel.id}/shift-log/${l.id}`, { method: 'DELETE' }), 'Shift entry deleted'); }}>✕</button><span>✓ {stamp(absOf(baseDate, l.startAt))} → {stamp(absOf(baseDate, l.endAt))} · {fmtDur(l.minutes)} · {opName(l.operatorId) || 'Unassigned'}{l.actualQty != null ? ` · ${trimNum(l.actualQty)}/${trimNum(l.plannedQty || 0)} qty` : ''}{l.downtimeMin > 0 ? ` · downtime ${l.downtimeMin}m${l.downtimeReason ? ` (${l.downtimeReason})` : ''}` : ''}{l.extraMin > 0 ? ` · extra ${l.extraMin}m` : ''}</span></div>)}
                        </div>
                      )}
                      {part && !shiftOpen ? (
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-[10px] text-amber-700">{recorded ? 'This shift is already recorded for this job.' : ''}</div>
                          <button className={btnPrimary} disabled={!!recorded} onClick={() => setShiftOpen(true)}><Check size={13} /> Complete this shift</button>
                        </div>
                      ) : part ? (
                        (() => {
                          const f = shiftForm(sel);
                          const lab = 'text-[11px] text-slate-500';
                          return (
                            <>
                              <div className="text-[11px] text-slate-600">{selShift?.name} · <b>{fmtDur(f.workMins)}</b> of work between the start and end below{f.downtimeN > 0 ? <span className="text-amber-700"> (after {f.downtimeN}m downtime — the job finishes {f.downtimeN}m later)</span> : ''}</div>
                              <label className={`${lab} block`}>Operator name
                                <SearchSelect
                                  value={f.operatorId}
                                  onChange={(v) => setF({ op: v })}
                                  placeholder="Unassigned"
                                  options={[{ value: '', label: 'Unassigned' }, ...operators.map((o) => ({ value: o.id, label: o.name }))]}
                                />
                              </label>
                              <div className="grid grid-cols-2 gap-2">
                                <div className={lab}>Shift start time<div className="mt-1"><DateTime12 value={f.startDt} onChange={(v) => setF({ start: v })} /></div></div>
                                <div className={lab}>Shift end time<div className="mt-1"><DateTime12 value={f.endDt} onChange={(v) => setF({ end: v })} /></div></div>
                              </div>
                              {f.downtimeN > 0 && (
                                <div className="flex items-center justify-between gap-2 border border-amber-200 bg-amber-50/60 rounded-md px-2 py-1.5 text-[11px] text-amber-800">
                                  <span>Downtime <b>{f.downtimeN}m</b>{f.dtRange ? ` • ${stamp(f.dtFromAbs)} → ${stamp(f.dtFromAbs + f.downtimeN)}` : ''}{f.reason ? ` • ${f.reason}` : ''}</span>
                                  <span className="flex gap-2 shrink-0">
                                    <button type="button" className="underline" onClick={() => setF({ dtModal: true })}>Edit</button>
                                    <button type="button" className="underline text-rose-600" onClick={() => setF({ dtOpen: false, downtime: '', dtFrom: '', dtTo: '', reason: '' })}>Remove</button>
                                  </span>
                                </div>
                              )}
                              <label className={`${lab} block`}>Remarks
                                <textarea className={`${inputCls} block w-full mt-1 h-14 py-1.5`} placeholder="Notes for the next shift (optional)" value={f.remarks} onChange={(e) => setF({ remarks: e.target.value })} />
                              </label>
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-[10px] text-amber-700">{recorded ? 'This shift is already recorded for this job.' : ''}</div>
                                <div className="flex gap-2">
                                  <button className={btnGhost} onClick={() => setShiftOpen(false)}>Cancel</button>
                                  <button className={btnPrimary} disabled={!!recorded || f.workMins <= 0} onClick={() => completeShift(sel)}><Check size={13} /> Save shift</button>
                                </div>
                              </div>
                            </>
                          );
                        })()
                      ) : (
                        <div className="text-[10px] text-slate-500">{nowOn ? 'Open the Day plan shift in which this job worked (it must have started — Now is ON) to record it.' : 'Open the Day plan shift in which this job worked to record it.'}</div>
                      )}
                    </div>
                  );
                })()}
                <div className="border border-slate-200 rounded-md p-2 space-y-2">
                  <div className="font-medium text-slate-700">Job finished? <span className="font-normal text-slate-400">— enter the end date and time</span></div>
                  <div className="flex items-end gap-2">
                    <label className="flex-1 text-[11px] text-slate-500">End time
                      <div className="mt-1">
                        <DateTime12 value={finishEndDt(sel)} onChange={setFinishAt} />
                      </div>
                    </label>
                    <button className={btnPrimary} onClick={() => { if (completeAt(sel, finishEndDt(sel))) closeJob(); }}><Check size={13} /> Mark done</button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-slate-500">Downtime from
                      <div className="mt-1"><DateTime12 live value={toInputDt(finishFromAbs)} onChange={(v) => { setFinishDownFrom(v); setFinishAt(''); }} /></div>
                    </label>
                    <label className="text-[11px] text-slate-500">Downtime to
                      <div className="mt-1"><DateTime12 live value={toInputDt(finishToAbs)} onChange={(v) => { setFinishDownTo(v); setFinishAt(''); }} /></div>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-slate-500">Downtime (minutes)
                      <input type="number" min="0" className={`${inputCls} block w-full mt-1`} placeholder="0" value={finishRange ? String(finishDownN) : finishDown} onChange={(e) => { setFinishDown(e.target.value); setFinishDownFrom(''); setFinishDownTo(''); setFinishAt(''); }} />
                    </label>
                    <label className="text-[11px] text-slate-500">Downtime reason
                      <SearchSelect value={finishReason} onChange={setFinishReason} placeholder="Select reason…" options={[{ value: '', label: 'No reason' }, ...downtimeReasons.map((x) => ({ value: x, label: x }))]} />
                    </label>
                  </div>
                  {finishDownN > 0 && <div className="text-[10px] text-amber-700">Machine stood still {finishDownN}m — the job finishes {finishDownN}m later and the downtime is not counted as worked time.</div>}
                  <div className="text-[10px] text-slate-500">
                    Started {stamp(sel.a.start)} • expected end {stamp(sel.a.end)}
                    {(() => {
                      const endAbs = absOf(baseDate, finishEndDt(sel).replace('T', ' '));
                      const diff = endAbs - sel.a.end;
                      return diff === 0 ? null : <span className={diff > 0 ? 'text-rose-600' : 'text-emerald-600'}> • {diff > 0 ? `${fmtDur(diff)} later` : `${fmtDur(-diff)} earlier`} than expected</span>;
                    })()}
                  </div>
                  <div className="flex items-center gap-2">
                    <input type="number" min="0" className={`${inputCls} flex-1`} placeholder={`Or actual minutes (plan ${Math.round(sel.planned)})`} value={actualInput} onChange={(e) => setActualInput(e.target.value)} />
                    <button className={btnGhost} disabled={actualInput === ''} onClick={() => { const mins = Number(actualInput); const rs = sel.a.workedN ? sel.a.segs[sel.a.workedN]?.s ?? sel.a.start : sel.a.start; const rest = Math.max(mins - Number(sel.workedMin || 0), 0); const endAbs = rest > 0 ? place(rs, rest, machineIntervals(shifts, downtimes, sel.machineId, 'actual', baseDate)).end : rs; patchJob(sel.id, { actualMin: mins, status: 'DONE', ...doneFields(sel, endAbs) }, 'Actual time saved, later jobs re-planned'); closeJob(); }}>Save</button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {(() => {
                    // The operator box works on the shift being viewed: the job's first shift changes the job's own
                    // operator; a later shift (e.g. Shift B) gets its own operator for this job only.
                    const sg = (sel.a?.segs || []).find((g) => g.e > winS && g.s < winE);
                    const abs = sg ? Math.max(sg.s, winS) : sel.a.start;
                    const win = shiftWindowOf(abs);
                    const startShift = isStartShift(sel, abs) || !win;
                    const from = startShift ? sel.a.start : Math.max(sel.a.start, win.ws);
                    const to = startShift ? sel.a.end : Math.min(sel.a.end, win.we);
                    const pick = !startShift ? jobShiftOperators.find((o) => o.jobId === sel.id && absOf(baseDate, o.shiftStart) === win.ws) : null;
                    const defId = startShift ? defaultOperatorId(sel.machineId, sel.p.start) : defaultOperatorId(sel.machineId, abs);
                    const value = startShift ? (sel.status === 'DONE' && sel.actualOperatorId ? sel.actualOperatorId : sel.operatorId) ?? '' : pick?.operatorId ?? '';
                    return (
                      <label className="text-[11px] text-slate-500">Operator <span className="text-indigo-600">· {(win?.shift?.name || selShift?.name || 'this shift')}</span>
                        <SearchSelect
                          value={value}
                          onChange={(v) => {
                            const clash = v && sel.status !== 'DONE' ? operatorClash(Number(v), from, to, [sel.id]) : [];
                            if (clash.length) {
                              say('error', `${opName(Number(v))} is busy at this time (${clashText(clash)}). Choose another operator.`);
                              return;
                            }
                            if (startShift) {
                              patchJob(sel.id, { operatorId: v ? Number(v) : null, ...(sel.status === 'DONE' ? { actualOperatorId: v ? Number(v) : null } : {}) });
                            } else {
                              run(() => api(`/jobs/${sel.id}/shift-operator`, { method: 'PUT', body: { shiftStart: absToDt(win.ws), operatorId: v ? Number(v) : null } }), `Operator set for ${win.shift?.name || 'this shift'}`);
                            }
                          }}
                          placeholder="Unassigned"
                          options={[
                            { value: '', label: opName(defId) ? `Shift default (${opName(defId)})` : 'Unassigned' },
                            ...operators.map((o) => {
                              const busy = sel.status !== 'DONE' && operatorClash(o.id, from, to, [sel.id]).length > 0;
                              return { value: o.id, disabled: busy, label: `${operatorOptionLabel(o, from, to, [sel.id])}${busy ? ' — not available at this time' : ''}` };
                            })
                          ]}
                        />
                      </label>
                    );
                  })()}
                  <label className="text-[11px] text-slate-500">Machine
                    <SearchSelect value={sel.machineId} onChange={(v) => patchJob(sel.id, { machineId: Number(v) })} options={machines.map((m) => ({ value: m.id, label: m.name }))} placeholder="Select machine…" />
                  </label>
                </div>
                <div className="flex justify-between">
                  <div className="flex gap-1">
                    <button className={btnGhost} onClick={() => moveJob(sel.id, 'up')} title="Run earlier"><ArrowUp size={13} /></button>
                    <button className={btnGhost} onClick={() => moveJob(sel.id, 'down')} title="Run later"><ArrowDown size={13} /></button>
                  </div>
                  <div className="flex gap-1">
                    {(sel.status !== 'PENDING' || Number(sel.workedMin) > 0 || shiftLogs.some((l) => l.jobId === sel.id)) && (
                      <button
                        className={`${btnGhost} text-amber-700 border-amber-300 hover:bg-amber-50`}
                        title="Remove the recorded / actual work and shift entries. The planned timeline stays."
                        onClick={() => {
                          if (!window.confirm('Clear the actual work of this job (status, recorded shifts, actual times)?\nThe planned timeline stays as it is.')) return;
                          run(() => api(`/jobs/${sel.id}/clear-actual`, { method: 'POST' }), 'Actual cleared — the plan is unchanged');
                        }}
                      >
                        Clear actual (keep plan)
                      </button>
                    )}
                    <button className={`${btnGhost} text-rose-600`} onClick={() => removeJob(sel.id)} title="Deletes the whole job including its plan"><Trash2 size={13} /> Remove</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Add downtime: its own small window (from – to, minutes calculated, reason); the values go into "Only this shift done?" */}
      {sel && sf.dtModal && shiftPart(sel) && (() => {
        const f = shiftForm(sel);
        const lab = 'text-[11px] text-slate-500';
        const closeDt = () => setF({ dtModal: false });
        return (
          <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/40 p-4" onClick={closeDt}>
            <div className="w-full max-w-lg bg-white rounded-xl shadow-2xl border border-slate-200" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
                <div>
                  <div className="text-sm font-semibold text-slate-800">Add downtime</div>
                  <div className="text-[11px] text-slate-500">{sel.part} · {sel.operation} · {machineName(sel.machineId)}</div>
                </div>
                <button className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" onClick={closeDt} title="Close"><X size={18} /></button>
              </div>
              <div className="p-4 space-y-3 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className={lab}>Downtime from<div className="mt-1"><DateTime12 live value={f.dtFromDt} onChange={(v) => setF({ dtFrom: v })} /></div></div>
                  <div className={lab}>Downtime to<div className="mt-1"><DateTime12 live value={f.dtToDt} onChange={(v) => setF({ dtTo: v })} /></div></div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className={`${lab} block`}>Downtime (minutes)
                    <input type="number" min="0" className={`${inputCls} block w-full mt-1`} placeholder="0" value={f.dtRange ? String(f.downtimeN) : f.downtime} onChange={(e) => setF({ downtime: e.target.value, dtFrom: '', dtTo: '' })} />
                  </label>
                  <label className={`${lab} block`}>Downtime reason
                    <SearchSelect
                      value={f.reason}
                      onChange={(v) => setF({ reason: v })}
                      placeholder="Select reason…"
                      options={[{ value: '', label: 'No reason' }, ...downtimeReasons.map((x) => ({ value: x, label: x }))]}
                    />
                  </label>
                </div>
                {f.downtimeN > 0 && <div className="text-[10px] text-amber-700">Machine stood still {f.downtimeN}m — the job finishes {f.downtimeN}m later and the downtime is not counted as worked time.</div>}
                <div className="flex justify-between gap-2 pt-1">
                  <button className={btnGhost} onClick={() => setF({ dtModal: false, dtOpen: false, downtime: '', dtFrom: '', dtTo: '', reason: '' })}>Cancel</button>
                  <button
                    className={btnPrimary}
                    disabled={f.downtimeN <= 0}
                    onClick={() => {
                      // saved at once as a breakdown on this machine at that time: grey block on the timeline, the job moves later by it
                      const from = f.dtFromAbs;
                      const to = from + f.downtimeN;
                      const n = f.downtimeN;
                      const reason = f.reason || '';
                      setF({ dtModal: false, dtOpen: false, downtime: '', dtFrom: '', dtTo: '', reason: '' });
                      run(() => api('/downtime', { method: 'POST', body: { machineId: sel.machineId, startAt: absToDt(from), endAt: absToDt(to), reason, planned: false } }), `Downtime ${n}m added — the job finishes ${n}m later`);
                    }}
                  ><Check size={13} /> Add downtime</button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {/* Edit planned job: the same form layout as Plan a job (work order and operation stay as planned) */}
      {editJob && (() => {
        const er = rows.find((x) => x.id === editJob.id);
        if (!er) return null;
        const { edited, startFix, live, previews, tmps } = editRun(er);
        const info = setupInfo(er);
        const opId = editJob.operatorId ? Number(editJob.operatorId) : null;
        const endAbs = previews.length ? previews[previews.length - 1]?.end : live?.end;
        const clash = opId && live ? operatorClash(opId, live.start, endAbs ?? live.end, [er.id]) : [];
        const myTotal = edited.setupMin + edited.qty * edited.cycleMin;
        const total = myTotal + tmps.reduce((s, t) => s + t.setupMin + t.qty * t.cycleMin, 0);
        // same layout as the "+ Plan job" pop-up: job details on the left, setups and timing on the right
        const machineOpts = machines.map((m) => ({ value: String(m.id), label: `${m.name} • free ${stamp(machineFreeAt(m.id))}` }));
        return (
          <div className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-900/40 p-4 overflow-y-auto" onClick={() => setEditJob(null)}>
            <div className="relative w-full max-w-[1320px] my-6" onClick={(e) => e.stopPropagation()}>
              <button className="absolute right-3 top-2 z-10 p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100" onClick={() => setEditJob(null)} title="Close"><X size={18} /></button>
              <div className="shadow-2xl rounded-xl">
                <Section title="Edit planned job" hint="times are calculated for you">
                  <div className="grid grid-cols-1 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)] gap-5 items-start text-[11px] text-slate-500">
                    {/* left — job details */}
                    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
                      <div className="flex items-center gap-1.5 pb-1 text-xs font-semibold text-slate-700 border-b border-slate-200"><ClipboardList size={13} className="text-indigo-500" /> Job details</div>
                      <div className="block"><b className="text-indigo-600">1</b> Assembly / part (work order)
                        <div className="mt-1 min-h-8 px-2 py-1.5 flex items-center rounded-md border border-slate-200 bg-white text-xs text-slate-700">{er.partCode || er.part}{er.partName ? ` — ${er.partName}` : ''}{er.woNumber ? ` • ${er.woNumber}` : ''}</div>
                      </div>
                      <div className="block"><b className="text-indigo-600">2</b> Setup / operation
                        <div className="mt-1 min-h-8 px-2 py-1.5 flex items-center rounded-md border border-slate-200 bg-white text-xs text-slate-700">{er.operation}</div>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="block"><b className="text-indigo-600">3</b> Quantity
                          <input type="number" min="1" className={`${inputCls} block w-full`} value={editJob.qty} onChange={(e) => setEditJob({ ...editJob, qty: e.target.value })} />
                        </label>
                        <label className="block"><b className="text-indigo-600">5</b> Operator
                          <SearchSelect
                            value={editJob.operatorId}
                            onChange={(v) => setEditJob({ ...editJob, operatorId: v === '' || v == null ? '' : String(v) })}
                            placeholder="Unassigned"
                            options={[
                              { value: '', label: 'Unassigned' },
                              ...operators.map((o) => {
                                const busy = live ? operatorClash(o.id, live.start, live.end, [er.id]).length > 0 : false;
                                return { value: String(o.id), disabled: busy, label: `${live ? operatorOptionLabel(o, live.start, live.end, [er.id]) : o.name}${busy ? ' — not available at this time' : ''}` };
                              })
                            ]}
                          />
                        </label>
                      </div>
                      {clash.length > 0 && <span className="block text-[10px] text-rose-600 font-medium">⛔ {opName(opId)} is busy at this time ({clashText(clash)}). Choose another operator, or change the machine / start time.</span>}
                      <label className="block"><b className="text-indigo-600">4</b> Machine
                        <SearchSelect
                          value={editJob.machineId}
                          onChange={(v) => setEditJob({ ...editJob, machineId: String(v) })}
                          placeholder="—"
                          options={machineOpts}
                        />
                      </label>
                    </div>
                    {/* right — setups, start / end time, and the save button */}
                    <div className="space-y-2 min-w-0">
                      <div className="flex items-center gap-1.5 pb-1 text-xs font-semibold text-slate-700 border-b border-slate-200"><CalendarClock size={13} className="text-indigo-500" /> Setups &amp; timing</div>
                      <div className="border border-slate-200 rounded-lg p-2.5 space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="text-xs font-medium text-slate-700">Setups for {info.baseOp} <span className="font-normal text-slate-400">— each setup has its own cycle time</span></div>
                          <button className={btnGhost} onClick={() => setEditJob({ ...editJob, extra: [...editJob.extra, { cycle: editJob.cycle }] })}><Plus size={12} /> Add setup</button>
                        </div>
                        <div className="rounded-lg border border-slate-200 bg-white">
                          <table className="w-full table-fixed text-xs">
                            <colgroup>
                              <col className="w-[110px]" />
                              <col className="w-[120px]" />
                              <col className="w-[110px]" />
                              <col />
                              <col className="w-[300px]" />
                              <col className="w-[32px]" />
                            </colgroup>
                            <thead className="bg-slate-50 border-b border-slate-100">
                              <tr className="text-[10px] font-medium text-slate-500 whitespace-nowrap">
                                <th className="px-2 py-1.5 text-left">Setup</th>
                                <th className="px-1 py-1.5 text-left text-indigo-600">Execution time</th>
                                <th className="px-1 py-1.5 text-left text-amber-600">Setup overtage</th>
                                <th className="px-1 py-1.5 text-left">Machine</th>
                                <th className="px-1 py-1.5 text-left">Start time <span className="font-normal text-slate-400">→ end (auto)</span></th>
                                <th />
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {/* this job */}
                              <tr className="align-middle">
                                <td className="px-2 py-2">
                                  <div className="flex items-center gap-1">
                                    <span className="h-5 min-w-[1.4rem] px-1 flex items-center justify-center rounded bg-indigo-100 text-[10px] font-bold text-indigo-700">S{info.myNo}</span>
                                    <span className="font-semibold text-slate-800 truncate">Setup {info.myNo}</span>
                                  </div>
                                  {editJob.planEnd && <div className="mt-0.5 text-[9px] leading-tight text-slate-400" title="End saved on the production plan">Plan end {new Date(editJob.planEnd).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })}</div>}
                                </td>
                                {/* Execution time = qty × time per piece + setup time (without the overtime); time per piece can be changed */}
                                <td className="px-1 py-2 whitespace-nowrap" title={`${edited.qty} × ${edited.cycleMin}m + ${editJob.baseSetup != null ? editJob.baseSetup : edited.setupMin}m setup`}>
                                  <span className="inline-flex h-7 items-center rounded-md border border-indigo-100 bg-indigo-50 px-2 font-semibold text-indigo-700">{Math.round((edited.qty * edited.cycleMin + (editJob.baseSetup != null ? editJob.baseSetup : edited.setupMin)) * 100) / 100} min</span>
                                </td>
                                {/* Setup overtime: extra minutes for this setup — added to its time, so its end moves later */}
                                <td className="px-1 py-2">
                                  <div className="relative">
                                    <input type="number" min="0" placeholder="0" title={editJob.baseSetup != null ? "Setup overtage (min) — added to this setup's time" : 'Loading the setup time…'} disabled={editJob.baseSetup == null}
                                      className="h-7 w-full pl-2 pr-8 text-xs border border-amber-200 rounded-md bg-amber-50/60 focus:outline-none focus:ring-2 focus:ring-amber-200 focus:border-amber-400 disabled:opacity-50"
                                      value={editJob.over} onChange={(e) => setEditJob({ ...editJob, over: e.target.value })} />
                                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-slate-400 pointer-events-none">min</span>
                                  </div>
                                </td>
                                <td className="px-1 py-2">
                                  <SearchSelect small listMax={170} value={editJob.machineId} onChange={(v) => setEditJob({ ...editJob, machineId: String(v) })} placeholder="—" options={machineOpts} />
                                </td>
                                <td className="px-1 py-2">
                                  <div className="rounded-md border border-blue-300 bg-blue-50 px-1 py-1 [&>span]:flex-nowrap [&>span]:gap-0.5 [&_select]:h-7 [&_select]:text-[11px] [&_input]:h-7 [&_input]:text-[11px] [&_input]:px-1 [&_input[type=date]]:w-[108px]">
                                    <DateTime12 value={editJob.startAt || (live ? toInputDt(live.start) : '')} onChange={(v) => setEditJob({ ...editJob, startAt: v })} />
                                  </div>
                                  <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-600">
                                    <Clock size={11} className="text-indigo-400" />
                                    <span>ends <b className="text-indigo-800">{live ? dtLabel(live.end) : '—'}</b></span>
                                    {startFix && <button className="ml-auto text-[10px] text-indigo-600 hover:underline" onClick={() => setEditJob({ ...editJob, startAt: '' })}>Auto start</button>}
                                  </div>
                                </td>
                                <td />
                              </tr>
                              {/* setups added in this form */}
                              {editJob.extra.map((x, i) => (
                                <tr key={i} className="align-middle">
                                  <td className="px-2 py-2">
                                    <div className="flex items-center gap-1">
                                      <span className="h-5 min-w-[1.4rem] px-1 flex items-center justify-center rounded bg-indigo-100 text-[10px] font-bold text-indigo-700">S{info.nextNo + i}</span>
                                      <span className="font-semibold text-slate-800 truncate">Setup {info.nextNo + i}</span>
                                    </div>
                                    <div className="mt-0.5 text-[9px] text-indigo-600">new</div>
                                  </td>
                                  <td className="px-1 py-2 whitespace-nowrap">
                                    <span className="inline-flex h-7 items-center rounded-md border border-indigo-100 bg-indigo-50 px-2 font-semibold text-indigo-700">{Math.round((tmps[i].setupMin + tmps[i].qty * tmps[i].cycleMin) * 100) / 100} min</span>
                                  </td>
                                  <td className="px-1 py-2 text-slate-300">—</td>
                                  <td className="px-1 py-2 truncate text-slate-700">{machineName(edited.machineId)}</td>
                                  <td className="px-1 py-2 text-[11px] text-slate-600">
                                    <div className="flex items-center gap-1">
                                      <Clock size={11} className="text-indigo-400" />
                                      {previews[i] ? <span>{dtLabel(previews[i].start)} → <b className="text-indigo-800">{dtLabel(previews[i].end)}</b></span> : '—'}
                                    </div>
                                  </td>
                                  <td className="py-2 text-center">
                                    <button className="p-1 text-slate-400 hover:text-rose-600" onClick={() => setEditJob({ ...editJob, extra: editJob.extra.filter((_, k) => k !== i) })} title="Remove setup"><Trash2 size={13} /></button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div className="flex justify-between text-xs text-slate-700 bg-indigo-50/60 border border-indigo-100 rounded-md px-2.5 py-1.5">
                          <span>Total <b className="text-indigo-700">{fmtDur(total)}</b>{tmps.length > 0 && <span className="text-slate-400"> ({[myTotal, ...tmps.map((t) => t.setupMin + t.qty * t.cycleMin)].map(fmtDur).join(' + ')})</span>}</span>
                          {opName(opId) && <span>Operator <b>{opName(opId)}</b></span>}
                        </div>
                      </div>
                      <div className="flex items-start justify-between gap-2 rounded-md bg-indigo-50/70 px-2.5 py-1.5 text-[11px] text-slate-600">
                        <span>ℹ Starts <b>{live ? dtLabel(live.start) : '—'}</b> + {durHM(total)} = ends <b>{endAbs != null ? dtLabel(endAbs) : '—'}</b></span>
                      </div>
                      <div className="flex gap-2">
                        <button className={`${btnGhost} flex-1`} onClick={() => setEditJob(null)}>Cancel</button>
                        <button className={`${btnPrimary} flex-[2]`} disabled={!(edited.qty > 0) || clash.length > 0 || editJob.extra.some((x) => !(Number(x.cycle) > 0))} onClick={saveEdit}><Check size={14} /> Save changes</button>
                      </div>
                    </div>
                  </div>
                </Section>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

export default ProductionScheduling;
