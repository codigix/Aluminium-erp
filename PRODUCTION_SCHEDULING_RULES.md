# Production Planning & Scheduling — Fixed Rules

Page: `/production/production-scheduling` — `frontend/src/pages/ProductionScheduling.jsx`
Backend: `backend/src/services/productionSchedulingService.js`

**Status: all rules below are agreed and FIXED. Do not change or break them. If a change is really needed, ask the product owner first.**
Related fixes outside this page are listed at the end.

---

## 1. How the schedule is calculated

| Item | Rule |
|---|---|
| Plan lane | The original plan. It is saved once per job (`baselineStart` / `baselineEnd`) and **never moves**. Jobs saved before this use the live plan *without* urgent jobs. |
| Actual lane | Calculated by `runSchedule(..., 'actual')`: jobs run one after another per machine, inside shift hours, skipping shift breaks and downtime. |
| Finished job (DONE) | Drawn from its saved real start / end (`actualStart` / `actualEnd`), not recalculated. Jobs after it start when it finished. |
| Hold | A held job is split: the part already worked (`workedMin` from `workedFrom`) + the rest, which runs after the jobs queued in front of it (e.g. urgent job). |
| Scheduled downtime (planned) | Excluded from time in **both** Plan and Actual lanes. |
| Breakdown (unplanned downtime) | Excluded from time in the **Actual lane only**. It is never drawn in the Plan lane. |
| Setups | Setup 1, Setup 2 … of one operation sit side by side, tagged `S1`, `S2`, … Each has its own shade (4 blues, light → dark, then repeating). |
| Bar text | Part code (`PART-…`) first, then `· S#`; second line = time range. |

## 2. Timeline look (fixed colours and layout)

* Day plan is the **first / default tab**. Tab order: Day plan, Day jobs, Week, Performance, Plan a job.
* Each machine block has two lanes: **Plan** (top) and **Actual** (bottom), a red dashed **NOW** line, and a legend footer.
* **Solid = actual, dashed = expected.** Hatched grey = downtime.
* Colours (constant `TL`): plan blue, done/actual green, hold yellow, urgent orange, late red.
* A running job is solid up to NOW, dashed after NOW.
* A late job: red dashed expected bar / red end stripe. **Downtime-only delay is never shown as late** (breakdown and downtime minutes are "excused").
* KPI summary cards are collapsible (UI only — calculations are unchanged).

## 3. Urgent jobs

1. An urgent job is shown in **both** the Plan row and the Actual row, every setup (S1, S2 …).
2. Jobs after an urgent job are pushed **past all its setups**. Example: urgent S1 8:00–9:40, S2 9:40–12:10 → next job starts 12:10 (in Plan and Actual).
3. "Hold & add urgent job" puts the running job on hold; it keeps the time already worked and continues after the urgent job.
4. Finishing an urgent setup returns held jobs to RUNNING **only when no other unfinished urgent job is left on that machine** (S2 must run before the held job resumes).
5. Removing an urgent job restores the held job(s) to their previous time.

## 4. Downtime

| Where | Rule |
|---|---|
| Downtime fields | Entered as **from → to**; minutes are calculated live (every minute digit counts at once) or typed as minutes. Default times shown: job planned start / end (shift start / end in the shift form). Only a changed value counts as downtime. |
| "Job finished?" | Downtime is **not worked time**; the end time moves later by it (10 min work + 10 min downtime = 20 min). A breakdown record is saved at the entered from → to. |
| "Add downtime" button (job popup, next to Hold / Hold & add urgent job) | Opens its own window. **Add downtime** saves a breakdown on the machine at once: grey block at that time, job finishes later by those minutes. |
| "Only this shift done?" | Collapsed behind **Complete this shift**. The shift is saved for its operator; the job stays RUNNING for the next shift. Downtime entered with from → to is also saved as a breakdown at that time and must be inside the shift. |
| Drawing | Breakdown = grey block in the Actual lane, same height as bars. The job bar is **cut** around it, so the block never hides the bar's text. A finished job with entered downtime shows the block at its real time (not at the end of the bar). |
| Why a job is later | Job popup shows "Why is it later than planned?" (own downtime, downtime of a job before it, breakdowns). Grey block tooltip shows the reason. |

## 5. Editing

* Pencil icon on a planned job opens the same form layout as **Plan a job**: Setup 1 cycle editable, extra setups can be added.
* Work order and operation stay as planned.

## 6. Related rules in other pages

* **Job Card → Reset Queue** deletes the job cards **and** their work orders (`/work-orders/delete-all`).
* **Production Plan → Create work orders** does **not** redirect to the work-order page; the plan list is refreshed instead.

* **Job Card → View (eye icon)** shows Production Scheduling data of the operation (`JobCardProductionPanel`, API `GET /job-cards/:id/scheduling-sync`). It is **read-only**: production entries are made only on the Production Scheduling page; the Job Card never creates or copies them. Match = work order + operation name (setups are `<operation> · Setup N`). Produced = shift entries (a Done job = its full quantity; setups of one operation use the slowest setup). Accepted / Rework come from the existing quality entries of the job card. The Production Scheduling page and its service were not changed for this.

## 7. Working agreement

* Minimal, scoped changes; no change to existing workflow, calculations or historical records.
* Every database change also gets an idempotent Prisma migration.
* "Check only" means a read-only report.
