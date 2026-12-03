/*
 * Shift-wise production performance + operator efficiency (pure calculation, no UI).
 *
 * Source data (all from the database through the scheduling board):
 *  - finished jobs with their REAL start / end / operator (saved when a job is marked Done)
 *  - the plan of each job (baseline start / end, planned minutes = setup + qty x cycle)
 *  - machine downtime records (scheduled + breakdown)
 *  - shifts and the operator assigned to each machine in each shift
 *
 * All times are minutes counted from 00:00 of `baseDate` (today = day 0), like the rest of the page.
 *
 * Definitions
 *  - A job belongs to the shift in which it STARTED and to the day on which it FINISHED.
 *  - Efficiency   = planned minutes of the finished jobs / actual minutes x 100
 *  - Extra time   = actual minutes beyond the planned minutes (per job, never negative)
 *  - Delay        = how much later the job finished than its original plan
 *  - Late start   = how much later the job started than its original plan (waiting for the machine / previous job)
 *  - Downtime     = machine downtime inside the shift window (scheduled and breakdown shown separately); counted
 *                   for the operator who was assigned to that machine in that shift.
 */
const DAY = 1440;

const toMin = (t) => {
  if (!t) return 0;
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + (m || 0);
};
const shEnd = (s) => {
  const a = toMin(s.start);
  const e = toMin(s.end);
  return e <= a ? e + DAY : e;
};
const dayDiff = (a, b) => Math.round((new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000);
const absOf = (baseDate, dt) => {
  const [date, time] = String(dt).split(' ');
  return dayDiff(baseDate, date) * DAY + toMin(time);
};
const overlap = (s1, e1, s2, e2) => Math.max(Math.min(e1, e2) - Math.max(s1, s2), 0);

const blank = () => ({ jobs: 0, parts: 0, qty: 0, planned: 0, actual: 0, extra: 0, saved: 0, late: 0, delay: 0, lateStart: 0, dtSched: 0, dtBreak: 0 });
const addJob = (t, j) => {
  t.jobs += j.jobs ?? 1;
  t.parts += j.parts || 0; // shifts worked on a job that is not finished in that shift
  t.qty += j.qty;
  t.planned += j.planned;
  t.actual += j.actual;
  t.extra += j.extra;
  t.saved += j.saved;
  t.late += j.delay > 0.5 ? 1 : 0;
  t.delay += j.delay;
  t.lateStart += j.lateStart;
};
const finish = (t) => ({ ...t, eff: t.actual > 0 ? (t.planned / t.actual) * 100 : null });

export const buildPerformance = ({ rows, downtimes, shifts, machines, operators, baseDate, nowAbs, fromDay, toDay, shiftId = 'ALL', operatorOf, shiftLogs = [] }) => {
  const opName = (id) => operators.find((o) => String(o.id) === String(id))?.name || 'Unassigned';
  const machineName = (id) => machines.find((m) => m.id === id)?.name || '—';
  const shiftById = new Map(shifts.map((s) => [s.id, s]));
  const wantShift = (id) => shiftId === 'ALL' || String(id) === String(shiftId);

  const fromAbs = fromDay * DAY;
  const toAbs = (toDay + 1) * DAY;

  const shiftOfStart = (abs) => {
    const m = ((abs % DAY) + DAY) % DAY;
    return shifts.find((s) => (m >= toMin(s.start) && m < shEnd(s)) || (m + DAY >= toMin(s.start) && m + DAY < shEnd(s))) || null;
  };

  const total = blank();
  const opMap = new Map(); // `${operatorId}|${shiftId}`
  const mcMap = new Map(); // `${machineId}|${shiftId}`
  const opAll = new Map(); // operatorId -> totals across shifts (delay contributors)
  const mcAll = new Map(); // machineId  -> totals across shifts
  const getRow = (map, key, init) => {
    if (!map.has(key)) map.set(key, { ...init, ...blank() });
    return map.get(key);
  };

  // ---- jobs recorded shift by shift: every shift entry counts for its own operator and shift ----
  const logsByJob = new Map();
  shiftLogs.forEach((l) => {
    if (!logsByJob.has(l.jobId)) logsByJob.set(l.jobId, []);
    logsByJob.get(l.jobId).push(l);
  });
  logsByJob.forEach((list, jobId) => {
    const r = rows.find((x) => x.id === jobId);
    if (!r || r.executionType === 'OUTSOURCE') return;
    const done = r.status === 'DONE';
    const planned = Number(r.planned) || 0;
    const logged = list.reduce((s, l) => s + l.minutes, 0);
    if (logged <= 0) return;
    // planned minutes are shared between the shifts in proportion to the time each one worked
    const ratio = done ? planned / logged : Math.min(1, planned / logged);
    const lastIdx = list.length - 1;
    list.forEach((l, i) => {
      const s = absOf(baseDate, l.startAt);
      const e = absOf(baseDate, l.endAt);
      if (!(e >= fromAbs && e < toAbs)) return;
      const sh = shiftById.get(l.shiftId) || shiftOfStart(s);
      const shId = sh ? sh.id : 0;
      if (!wantShift(shId)) return;
      const plannedShare = l.minutes * ratio;
      const isLast = done && i === lastIdx;
      const j = {
        jobs: isLast ? 1 : 0,
        parts: isLast ? 0 : 1,
        // quantity entered for the shift when there is one, otherwise the whole quantity counts on the last shift
        qty: l.actualQty != null ? l.actualQty : isLast ? Number(r.qty) || 0 : 0,
        planned: plannedShare,
        actual: l.minutes,
        extra: Math.max(l.minutes - plannedShare, 0) + (l.extraMin || 0),
        saved: Math.max(plannedShare - l.minutes, 0),
        delay: isLast && r.p ? Math.max(e - r.p.end, 0) : 0,
        lateStart: i === 0 && r.p ? Math.max(s - r.p.start, 0) : 0
      };
      const opId = l.operatorId;
      addJob(total, j);
      addJob(getRow(opMap, `${opId || 0}|${shId}`, { operatorId: opId || 0, name: opName(opId), shiftId: shId, shiftName: sh ? sh.name : 'Other' }), j);
      addJob(getRow(mcMap, `${r.machineId}|${shId}`, { machineId: r.machineId, name: machineName(r.machineId), shiftId: shId, shiftName: sh ? sh.name : 'Other' }), j);
      addJob(getRow(opAll, String(opId || 0), { operatorId: opId || 0, name: opName(opId) }), j);
      addJob(getRow(mcAll, String(r.machineId), { machineId: r.machineId, name: machineName(r.machineId) }), j);
    });
  });

  // ---- finished jobs with real times saved ----
  let unrecorded = 0;
  rows.forEach((r) => {
    if (logsByJob.has(r.id)) return; // already counted shift by shift above
    if (r.status !== 'DONE' || r.executionType === 'OUTSOURCE') return;
    if (!(r.actualStart && r.actualEnd)) {
      // finished before real times were saved: counted so the page can say how many are not included
      const endGuess = r.a ? r.a.end : null;
      if (endGuess == null || (endGuess >= fromAbs && endGuess < toAbs)) unrecorded += 1;
      return;
    }
    const s = absOf(baseDate, r.actualStart);
    const e = absOf(baseDate, r.actualEnd);
    if (!(e >= fromAbs && e < toAbs)) return;
    const sh = shiftOfStart(s);
    const shId = sh ? sh.id : 0;
    if (!wantShift(shId)) return;

    const planned = Number(r.planned) || 0;
    const actual = r.actualMin != null ? Number(r.actualMin) : e - s;
    const j = {
      qty: Number(r.qty) || 0,
      planned,
      actual,
      extra: Math.max(actual - planned, 0),
      saved: Math.max(planned - actual, 0),
      delay: r.p ? Math.max(e - r.p.end, 0) : 0,
      lateStart: r.p ? Math.max(s - r.p.start, 0) : 0
    };
    const opId = operatorOf ? operatorOf(r) : r.operatorId;

    addJob(total, j);
    addJob(getRow(opMap, `${opId || 0}|${shId}`, { operatorId: opId || 0, name: opName(opId), shiftId: shId, shiftName: sh ? sh.name : 'Other' }), j);
    addJob(getRow(mcMap, `${r.machineId}|${shId}`, { machineId: r.machineId, name: machineName(r.machineId), shiftId: shId, shiftName: sh ? sh.name : 'Other' }), j);
    addJob(getRow(opAll, String(opId || 0), { operatorId: opId || 0, name: opName(opId) }), j);
    addJob(getRow(mcAll, String(r.machineId), { machineId: r.machineId, name: machineName(r.machineId) }), j);
  });

  // ---- downtime inside each shift window (never counts the future) ----
  const reasonMin = new Map();
  for (let d = fromDay; d <= toDay; d += 1) {
    shifts.forEach((sh) => {
      if (!wantShift(sh.id)) return;
      const ws = d * DAY + toMin(sh.start);
      const we = Math.min(d * DAY + shEnd(sh), nowAbs);
      if (ws >= we) return;
      downtimes.forEach((dt) => {
        const mins = overlap(ws, we, absOf(baseDate, dt.startAt), absOf(baseDate, dt.endAt));
        if (mins <= 0) return;
        const key = dt.reason || 'No reason';
        reasonMin.set(key, (reasonMin.get(key) || 0) + mins);
        // machine row
        const mr = getRow(mcMap, `${dt.machineId}|${sh.id}`, { machineId: dt.machineId, name: machineName(dt.machineId), shiftId: sh.id, shiftName: sh.name });
        const mAll = getRow(mcAll, String(dt.machineId), { machineId: dt.machineId, name: machineName(dt.machineId) });
        // operator who was assigned to this machine in this shift
        const opId = sh.operators ? sh.operators[dt.machineId] : null;
        const orow = getRow(opMap, `${opId || 0}|${sh.id}`, { operatorId: opId || 0, name: opName(opId), shiftId: sh.id, shiftName: sh.name });
        const oAll = getRow(opAll, String(opId || 0), { operatorId: opId || 0, name: opName(opId) });
        const field = dt.planned ? 'dtSched' : 'dtBreak';
        mr[field] += mins; mAll[field] += mins; orow[field] += mins; oAll[field] += mins;
        total[field] += mins;
      });
    });
  }

  const byDelay = (a, b) => b.delay - a.delay || (a.eff ?? 999) - (b.eff ?? 999);
  // a row shows when it has finished jobs, shift work on a job still running, or downtime
  const hasData = (r) => r.jobs > 0 || r.parts > 0 || r.actual > 0 || r.dtSched + r.dtBreak > 0;
  const operatorRows = [...opMap.values()].map(finish).filter(hasData).sort(byDelay);
  const machineRows = [...mcMap.values()].map(finish).filter(hasData).sort(byDelay);
  const topOperators = [...opAll.values()].map(finish).filter((r) => r.delay > 0 || r.extra > 0).sort((a, b) => b.delay + b.extra - (a.delay + a.extra)).slice(0, 5);
  const topMachines = [...mcAll.values()].map(finish).filter((r) => r.delay > 0 || r.extra > 0 || r.dtBreak > 0).sort((a, b) => b.delay + b.dtBreak - (a.delay + a.dtBreak)).slice(0, 5);
  const reasons = [...reasonMin.entries()].map(([reason, min]) => ({ reason, min })).sort((a, b) => b.min - a.min);

  return { totals: finish(total), operatorRows, machineRows, topOperators, topMachines, reasons, unrecorded, shiftById };
};
