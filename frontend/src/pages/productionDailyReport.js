// Daily Production Report (print / "Save as PDF") for the Production Scheduling page.
// Read-only: it only formats data the page already holds. It never changes the schedule or any record.
import spTechLogo from '../assets/sp_techpioneer_logo.png';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dur = (min) => {
  const v = Math.max(Math.round(min || 0), 0);
  return `${String(Math.floor(v / 60)).padStart(2, '0')} h ${String(v % 60).padStart(2, '0')} min`;
};
const pctText = (n) => `${n.toFixed(1)} %`;

const STATUS = {
  DONE: { text: 'Completed', cls: 'st-done', icon: '✔' },
  RUNNING: { text: 'Running', cls: 'st-run', icon: '▶' },
  HOLD: { text: 'Held', cls: 'st-hold', icon: '❚❚' },
  PENDING: { text: 'Planned', cls: 'st-plan', icon: '○' }
};

/**
 * data = {
 *   dateLabel, generatedLabel, machineLabel,
 *   machines:  [{ id, name, planned, actual, down, jobs, done, running, held, produced }],
 *   jobs:      [{ partCode, woNumber, operation, machine, operator, planStart, planEnd, actStart, actEnd,
 *                 produced, accepted, rework, status, late }],
 *   downtimes: [{ machine, from, to, minutes, reason }]
 * }
 */
export const buildDailyReportHtml = (data) => {
  const { machines, jobs, downtimes } = data;
  const sum = (arr, k) => arr.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const util = (m) => (m.planned > 0 ? Math.min((m.actual / m.planned) * 100, 100) : 0);

  const tot = {
    jobs: sum(machines, 'jobs'),
    done: sum(machines, 'done'),
    running: sum(machines, 'running'),
    held: sum(machines, 'held'),
    planned: sum(machines, 'planned'),
    actual: sum(machines, 'actual'),
    down: sum(machines, 'down'),
    produced: sum(machines, 'produced')
  };
  const totUtil = tot.planned > 0 ? Math.min((tot.actual / tot.planned) * 100, 100) : 0;
  const accepted = jobs.reduce((s, j) => s + (j.accepted == null ? 0 : j.accepted), 0);
  const rework = jobs.reduce((s, j) => s + (j.rework == null ? 0 : j.rework), 0);
  const late = jobs.filter((j) => j.late).length;

  // Analysis line (remarks)
  const remarks = [];
  remarks.push(`${tot.jobs} job(s) on the plan: ${tot.done} completed, ${tot.running} running, ${tot.held} held, ${tot.jobs - tot.done - tot.running - tot.held} not started.`);
  if (late) remarks.push(`${late} job(s) are running later than the original plan.`);
  if (tot.down > 0) {
    const byReason = {};
    downtimes.forEach((d) => { byReason[d.reason || 'No reason entered'] = (byReason[d.reason || 'No reason entered'] || 0) + d.minutes; });
    const top = Object.entries(byReason).sort((a, b) => b[1] - a[1])[0];
    remarks.push(`Total downtime ${dur(tot.down)}; largest cause: ${top[0]} (${dur(top[1])}).`);
  } else {
    remarks.push('No downtime recorded.');
  }
  const best = machines.filter((m) => m.planned > 0).sort((a, b) => util(b) - util(a));
  if (best.length > 1) remarks.push(`Best utilization: ${best[0].name} (${pctText(util(best[0]))}); lowest: ${best[best.length - 1].name} (${pctText(util(best[best.length - 1]))}).`);

  const dash = (v) => (v == null || v === '' ? '-' : esc(v));
  const logo = new URL(spTechLogo, window.location.href).href;

  const machineRows = machines.map((m, i) => `
    <tr><td>${i + 1}</td><td class="l">${esc(m.name)}</td><td>${m.jobs}</td><td>${m.done}</td><td>${m.running}</td><td>${m.held}</td>
    <td>${dur(m.planned)}</td><td>${dur(m.actual)}</td><td>${dur(m.down)}</td><td>${m.produced}</td><td>${pctText(util(m))}</td></tr>`).join('');

  const jobRows = jobs.map((j, i) => {
    const st = STATUS[j.status] || STATUS.PENDING;
    return `<tr><td>${i + 1}</td><td class="l">${esc(j.partCode)}</td><td>${esc(j.woNumber)}</td><td class="l">${esc(j.operation)}</td>
      <td class="l">${esc(j.machine)}</td><td class="l">${dash(j.operator)}</td>
      <td>${dash(j.planStart)}</td><td>${dash(j.planEnd)}</td><td>${dash(j.actStart)}</td><td>${dash(j.actEnd)}</td>
      <td>${dash(j.produced)}</td><td>${dash(j.accepted)}</td><td>${dash(j.rework)}</td>
      <td><span class="st ${st.cls}">${st.icon} ${st.text}${j.late && j.status !== 'DONE' ? ' · Late' : ''}</span></td></tr>`;
  }).join('');

  const downRows = downtimes.length
    ? downtimes.map((d, i) => `<tr><td>${i + 1}</td><td class="l">${esc(d.machine)}</td><td>${esc(d.from)}</td><td>${esc(d.to)}</td><td>${dur(d.minutes)}</td><td class="l">${esc(d.reason || '-')}</td></tr>`).join('')
    : '<tr><td colspan="6">No downtime recorded for this day</td></tr>';

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Daily Production Report - ${esc(data.dateLabel)}</title>
<style>
  @page { size: A4 portrait; margin: 7mm; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body { width: 100%; }
  body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; font-size: 8.5px; margin: 0; }
  @media screen { body { max-width: 800px; margin: 0 auto; padding: 12px; } }
  .hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  .brand { display: flex; align-items: center; gap: 8px; }
  .brand img { height: 44px; }
  .brand b { font-family: Georgia, serif; font-size: 17px; color: #1e3a5f; display: block; }
  .brand i { font-style: normal; font-weight: bold; color: #c2410c; letter-spacing: 2px; font-size: 9px; display: block; }
  .brand small { color: #475569; font-size: 7px; }
  .title { background: #14305a; color: #fff; font-weight: 800; font-size: 19px; padding: 9px 18px; border-left: 12px solid #f59e0b; white-space: nowrap; }
  .meta { display: flex; justify-content: center; gap: 18px; font-size: 10px; font-weight: bold; padding: 5px 4px 6px; border-bottom: 1px solid #cbd5e1; margin-bottom: 6px; }
  h3 { background: #14305a; color: #fff; display: inline-block; margin: 8px 0 4px; padding: 3px 16px 3px 10px; font-size: 11px; border-left: 6px solid #f59e0b; }
  .cards { display: grid; grid-template-columns: repeat(6, 1fr); gap: 5px; }
  .card { border-radius: 5px; padding: 6px 7px; border: 1px solid #cbd5e1; }
  .card span { display: block; font-size: 8.5px; color: #334155; }
  .card b { font-size: 16px; white-space: nowrap; }
  .c1 { background: #dbeafe; } .c2 { background: #d1fae5; } .c3 { background: #e0f2fe; } .c4 { background: #fef3c7; } .c5 { background: #ede9fe; } .c6 { background: #fee2e2; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #14305a; color: #fff; padding: 4px 2px; border: 1px solid #fff; font-size: 8px; }
  td { border: 1px solid #cbd5e1; padding: 3px 2px; text-align: center; white-space: nowrap; }
  td.l { text-align: left; white-space: normal; word-break: break-word; }
  .st { font-size: 7.5px; }
  tr { page-break-inside: avoid; }
  tr.total td { background: #dbeafe; font-weight: bold; }
  .st { display: inline-block; border-radius: 4px; padding: 2px 6px; font-weight: bold; white-space: nowrap; }
  .st-done { background: #16a34a; color: #fff; } .st-run { background: #dbeafe; color: #1d4ed8; }
  .st-hold { background: #fef3c7; color: #b45309; } .st-plan { background: #e2e8f0; color: #475569; }
  .two { display: grid; grid-template-columns: 1.7fr 1fr; gap: 14px; align-items: start; }
  .totals { border: 1px solid #cbd5e1; border-radius: 6px; padding: 6px 10px; }
  .totals div { display: flex; justify-content: space-between; padding: 2px 0; font-weight: bold; }
  .totals .u { background: #dcfce7; margin: 6px -10px -6px; padding: 6px 10px; font-size: 13px; color: #166534; }
  .remarks { margin-top: 12px; font-size: 10.5px; }
  .remarks ul { margin: 4px 0 0 16px; padding: 0; }
  .sign { display: flex; justify-content: flex-end; gap: 60px; margin-top: 34px; }
  .sign div { border-top: 1px solid #0f172a; padding-top: 3px; width: 140px; text-align: center; }
  .note { font-size: 8.5px; color: #64748b; margin-top: 8px; }
</style></head><body>
  <div class="hdr">
    <div class="brand"><img src="${logo}" alt=""><div><b>SP TECHPIONEER</b><i>PRIVATE LIMITED</i><small>ENGINEERING A BETTER TOMORROW</small></div></div>
    <div class="title">DAILY PRODUCTION REPORT</div>
  </div>
  <div class="meta"><span>Report Date : ${esc(data.dateLabel)}</span><span>Machine : ${esc(data.machineLabel)}</span><span>Generated On : ${esc(data.generatedLabel)}</span></div>

  <h3>1. Overall Production Summary</h3>
  <div class="cards">
    <div class="card c1"><span>Total Jobs</span><b>${tot.jobs}</b></div>
    <div class="card c2"><span>Completed Jobs</span><b>${tot.done}</b></div>
    <div class="card c3"><span>Running Jobs</span><b>${tot.running}</b></div>
    <div class="card c4"><span>Held Jobs</span><b>${tot.held}</b></div>
    <div class="card c5"><span>Produced Qty</span><b>${tot.produced}</b></div>
    <div class="card c6"><span>Total Downtime</span><b>${dur(tot.down).replace(' min', 'm').replace(' h ', 'h ')}</b></div>
  </div>

  <h3>2. Machine-wise Production Summary</h3>
  <table><thead><tr><th>Sr. No.</th><th>Machine</th><th>Planned Jobs</th><th>Completed</th><th>Running</th><th>Held</th><th>Planned Time</th><th>Actual Time</th><th>Downtime</th><th>Produced Qty</th><th>Utilization</th></tr></thead>
  <tbody>${machineRows || '<tr><td colspan="11">No jobs planned for this day</td></tr>'}
  <tr class="total"><td></td><td>Total</td><td>${tot.jobs}</td><td>${tot.done}</td><td>${tot.running}</td><td>${tot.held}</td><td>${dur(tot.planned)}</td><td>${dur(tot.actual)}</td><td>${dur(tot.down)}</td><td>${tot.produced}</td><td>${pctText(totUtil)}</td></tr></tbody></table>

  <h3>3. Job-wise Production Details</h3>
  <table><thead><tr><th rowspan="2">Sr. No.</th><th rowspan="2">Part Code</th><th rowspan="2">Work Order</th><th rowspan="2">Operation (Setup)</th><th rowspan="2">Machine</th><th rowspan="2">Operator</th><th colspan="2">Planned</th><th colspan="2">Actual</th><th rowspan="2">Produced Qty</th><th rowspan="2">Accepted Qty</th><th rowspan="2">Rework Qty</th><th rowspan="2">Status</th></tr>
  <tr><th>Start</th><th>End</th><th>Start</th><th>End</th></tr></thead>
  <tbody>${jobRows || '<tr><td colspan="14">No jobs planned for this day</td></tr>'}</tbody></table>

  <div class="two">
    <div><h3>4. Downtime Details</h3>
    <table><thead><tr><th>Sr. No.</th><th>Machine</th><th>From</th><th>To</th><th>Duration</th><th>Reason</th></tr></thead><tbody>${downRows}</tbody></table></div>
    <div><h3>5. Final Totals</h3>
    <div class="totals">
      <div><span>Total Planned Time</span><span>${dur(tot.planned)}</span></div>
      <div><span>Total Actual Time</span><span>${dur(tot.actual)}</span></div>
      <div><span>Total Downtime</span><span>${dur(tot.down)}</span></div>
      <div><span>Total Produced Qty</span><span>${tot.produced}</span></div>
      <div><span>Total Accepted Qty</span><span>${accepted}</span></div>
      <div><span>Total Rework Qty</span><span>${rework}</span></div>
      <div class="u"><span>Overall Utilization</span><span>${pctText(totUtil)}</span></div>
    </div></div>
  </div>

  <div class="remarks"><b>Remarks :</b><ul>${remarks.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>
  <div class="note">Utilization = actual machine time ÷ planned machine time (max 100%). Accepted / Rework quantities are shown only where quality entries are recorded; "-" means not recorded.</div>
  <div class="sign"><div>Prepared By</div><div>Checked By</div><div>Approved By</div></div>
</body></html>`;
};

// Opens the report in a new tab and starts the print dialog (choose "Save as PDF" to download it).
export const openDailyReport = (data) => {
  const w = window.open('', '_blank');
  if (!w) throw new Error('The browser blocked the report window. Please allow pop-ups for this site.');
  w.document.open();
  w.document.write(buildDailyReportHtml(data));
  w.document.close();
  const go = () => { w.focus(); w.print(); };
  const img = w.document.images[0];
  if (img && !img.complete) { img.onload = go; img.onerror = go; } else setTimeout(go, 150);
};
