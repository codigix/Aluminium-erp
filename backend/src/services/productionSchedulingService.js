const pool = require('../config/db');

const JOB_STATUSES = ['PENDING', 'RUNNING', 'HOLD', 'DONE'];
const TIME_RE = /^\d{2}:\d{2}$/;
const DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

const fail = (message, status = 400) => {
  const error = new Error(message);
  error.status = status;
  return error;
};

const hm = (value) => (value ? String(value).slice(0, 5) : '');
const num = (value) => (value === null || value === undefined ? null : Number(value));

const normalizeTime = (value, label, required = true) => {
  if (value === null || value === undefined || value === '') {
    if (required) throw fail(`${label} is required`);
    return null;
  }
  if (!TIME_RE.test(String(value))) throw fail(`${label} must be HH:MM`);
  return `${value}:00`;
};

/* ------------------------------------------------------------------ */
/* Board: everything the page needs in one call                        */
/* ------------------------------------------------------------------ */
const getBoard = async () => {
  const [machines] = await pool.query(
    `SELECT id, workstation_code, workstation_name, COALESCE(NULLIF(workstation_type, ''), 'Other') AS workstation_type
     FROM workstations
     WHERE status IS NULL OR status = 'Active'
     ORDER BY workstation_name ASC`
  );

  const [operators] = await pool.query(
    `SELECT u.id,
            COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), u.username) AS name
     FROM users u
     WHERE u.status = 'ACTIVE'
     ORDER BY name ASC`
  );

  const [shiftRows] = await pool.query(
    `SELECT id, shift_code, shift_name, start_time, end_time, break_start, break_end
     FROM prod_shifts WHERE is_active = 1 ORDER BY start_time ASC, id ASC`
  );
  const [shiftOperatorRows] = await pool.query('SELECT shift_id, workstation_id, user_id FROM prod_shift_operators');
  const shifts = shiftRows.map((s) => {
    const assigned = {};
    shiftOperatorRows
      .filter((r) => r.shift_id === s.id && r.user_id)
      .forEach((r) => {
        assigned[r.workstation_id] = r.user_id;
      });
    return {
      id: s.id,
      code: s.shift_code,
      name: s.shift_name,
      start: hm(s.start_time),
      end: hm(s.end_time),
      breakStart: hm(s.break_start),
      breakEnd: hm(s.break_end),
      operators: assigned
    };
  });

  const [jobRows] = await pool.query(
    `SELECT j.id, j.work_order_id, w.wo_number, j.item_code, j.part_name, j.operation_name, j.execution_type,
            j.workstation_id, j.operator_id, j.vendor_name,
            j.qty, j.setup_min, j.cycle_min, j.actual_min, j.status, j.sort_no, j.outsource_stage,
            DATE_FORMAT(j.due_date, '%Y-%m-%d') AS due_date,
            j.is_urgent, j.worked_min,
            DATE_FORMAT(j.fixed_start, '%Y-%m-%d %H:%i') AS fixed_start,
            DATE_FORMAT(j.worked_from, '%Y-%m-%d %H:%i') AS worked_from,
            DATE_FORMAT(j.baseline_start, '%Y-%m-%d %H:%i') AS baseline_start,
            DATE_FORMAT(j.baseline_end, '%Y-%m-%d %H:%i') AS baseline_end,
            DATE_FORMAT(j.actual_start, '%Y-%m-%d %H:%i') AS actual_start,
            DATE_FORMAT(j.actual_end, '%Y-%m-%d %H:%i') AS actual_end,
            j.actual_operator_id,
            ppi.item_code AS plan_item_code
     FROM prod_schedule_jobs j
     LEFT JOIN work_orders w ON w.id = j.work_order_id
     LEFT JOIN production_plan_items ppi ON ppi.id = w.production_plan_item_id
     WHERE j.status <> 'DONE'
        OR j.updated_at >= DATE_SUB(NOW(), INTERVAL 2 DAY)
        OR j.actual_end >= DATE_SUB(NOW(), INTERVAL 30 DAY)
     ORDER BY j.workstation_id ASC, j.sort_no ASC, j.id ASC`
  );
  const jobs = jobRows.map((j) => ({
    id: j.id,
    workOrderId: j.work_order_id,
    woNumber: j.wo_number || '',
    part: j.item_code,
    partCode: j.plan_item_code || '', // part code of the production plan item (shown on the timeline)
    partName: j.part_name || '',
    operation: j.operation_name,
    executionType: j.execution_type,
    machineId: j.workstation_id,
    operatorId: j.operator_id,
    vendor: j.vendor_name || '',
    qty: num(j.qty),
    setupMin: num(j.setup_min),
    cycleMin: num(j.cycle_min),
    actualMin: num(j.actual_min),
    status: j.status,
    stage: j.outsource_stage,
    dueDate: j.due_date,
    isUrgent: !!j.is_urgent,
    fixedStart: j.fixed_start,
    workedMin: num(j.worked_min) || 0,
    workedFrom: j.worked_from,
    baselineStart: j.baseline_start,
    baselineEnd: j.baseline_end,
    actualStart: j.actual_start,
    actualEnd: j.actual_end,
    actualOperatorId: j.actual_operator_id
  }));

  const [downtimeRows] = await pool.query(
    `SELECT id, workstation_id, is_planned, reason,
            DATE_FORMAT(start_at, '%Y-%m-%d %H:%i') AS start_at,
            DATE_FORMAT(end_at, '%Y-%m-%d %H:%i') AS end_at
     FROM prod_machine_downtime
     WHERE end_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
     ORDER BY start_at ASC`
  );
  const downtimes = downtimeRows.map((d) => ({
    id: d.id,
    machineId: d.workstation_id,
    planned: !!d.is_planned,
    reason: d.reason || '',
    startAt: d.start_at,
    endAt: d.end_at
  }));

  const downtimeReasons = await listDowntimeReasons();

  const [logRows] = await pool.query(
    `SELECT id, job_id, workstation_id, operator_id, shift_id, minutes_worked, note,
            planned_qty, actual_qty, downtime_min, extra_min, downtime_reason,
            DATE_FORMAT(start_at, '%Y-%m-%d %H:%i') AS start_at,
            DATE_FORMAT(end_at, '%Y-%m-%d %H:%i') AS end_at
     FROM prod_job_shift_logs
     WHERE end_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)
        OR job_id IN (SELECT id FROM prod_schedule_jobs WHERE status <> 'DONE')
     ORDER BY start_at ASC, id ASC`
  );
  const shiftLogs = logRows.map((l) => ({
    id: l.id,
    jobId: l.job_id,
    machineId: l.workstation_id,
    operatorId: l.operator_id,
    shiftId: l.shift_id,
    minutes: Number(l.minutes_worked) || 0,
    note: l.note || '',
    plannedQty: num(l.planned_qty),
    actualQty: num(l.actual_qty),
    downtimeMin: Number(l.downtime_min) || 0,
    extraMin: Number(l.extra_min) || 0,
    downtimeReason: l.downtime_reason || '',
    startAt: l.start_at,
    endAt: l.end_at
  }));

  const [shiftOpRows] = await pool.query(
    `SELECT job_id, operator_id, DATE_FORMAT(shift_start, '%Y-%m-%d %H:%i') AS shift_start
     FROM prod_job_shift_operators
     WHERE shift_start >= DATE_SUB(NOW(), INTERVAL 31 DAY)`
  );
  const jobShiftOperators = shiftOpRows.map((r) => ({ jobId: r.job_id, shiftStart: r.shift_start, operatorId: r.operator_id }));

  return {
    shiftLogs,
    jobShiftOperators,
    machines: machines.map((m) => ({ id: m.id, code: m.workstation_code, name: m.workstation_name, type: m.workstation_type })),
    operators,
    shifts,
    jobs,
    downtimes,
    downtimeReasons
  };
};

// Downtime reasons (database list used by the "Schedule downtime" form)
const listDowntimeReasons = async () => {
  const [rows] = await pool.query('SELECT reason FROM prod_downtime_reasons WHERE is_active = 1 ORDER BY sort_no ASC, id ASC');
  return rows.map((r) => r.reason);
};

// One shift of a job that runs over several shifts, with the operator who worked it.
// finish=false: the job stays RUNNING and the minutes add to what it already ran (the next shift continues it).
// finish=true: only the entry is saved (the last shift, written while the job is marked Done).
const optNum = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) || Number(v) < 0 ? null : Number(v));
const addShiftLog = async (jobId, data = {}, userId = null) => {
  const [[job]] = await pool.query('SELECT id, workstation_id, status, worked_min FROM prod_schedule_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found', 404);
  const startAt = String(data.startAt || '');
  const endAt = String(data.endAt || '');
  if (!DATETIME_RE.test(startAt) || !DATETIME_RE.test(endAt)) throw fail('Shift start and end are required');
  if (endAt <= startAt) throw fail('Shift end must be after its start');
  const minutes = Number(data.minutes);
  if (!(minutes > 0)) throw fail('No work minutes to record for this shift');
  const finish = !!data.finish;
  if (!finish && job.status === 'DONE') throw fail('This job is already done');

  await pool.query(
    `INSERT INTO prod_job_shift_logs (job_id, workstation_id, operator_id, shift_id, start_at, end_at, minutes_worked, note,
                                     planned_qty, actual_qty, downtime_min, extra_min, downtime_reason, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [jobId, job.workstation_id, data.operatorId || null, data.shiftId || null, `${startAt}:00`, `${endAt}:00`, Math.round(minutes * 100) / 100, String(data.note || '').trim().slice(0, 255) || null,
      optNum(data.plannedQty), optNum(data.actualQty), Math.max(Math.round(Number(data.downtimeMin) || 0), 0), Math.max(Math.round(Number(data.extraMin) || 0), 0),
      String(data.downtimeReason || '').trim().slice(0, 150) || null, userId || null]
  );
  if (!finish) {
    await pool.query(
      `UPDATE prod_schedule_jobs
          SET worked_min = COALESCE(worked_min, 0) + ?,
              worked_from = COALESCE(worked_from, ?),
              status = 'RUNNING'
        WHERE id = ?`,
      [Math.round(minutes), `${startAt}:00`, jobId]
    );
  }
  return { ok: true };
};

// History: a copy of the job and its shift entries is kept in production_audit_log before recorded work is removed
const archiveJobs = async (db, ids, action, userId = null, reason = null) => {
  if (!ids.length) return;
  const [jobs] = await db.query('SELECT * FROM prod_schedule_jobs WHERE id IN (?)', [ids]);
  if (!jobs.length) return;
  const [logs] = await db.query('SELECT * FROM prod_job_shift_logs WHERE job_id IN (?)', [ids]);
  await db.query('INSERT INTO production_audit_log (entity_type, entity_id, action, old_value, reason, user_id) VALUES ?', [
    jobs.map((j) => ['prod_schedule_job', j.id, action, JSON.stringify({ job: j, shiftLogs: logs.filter((l) => l.job_id === j.id) }), reason, userId])
  ]);
};

// Deletes scheduled jobs with their shift records (history kept). db: the pool, or a connection inside a transaction
const removeJobs = async (db, ids, action, userId, reason) => {
  if (!ids.length) return 0;
  await archiveJobs(db, ids, action, userId, reason);
  await db.query('DELETE FROM prod_job_shift_logs WHERE job_id IN (?)', [ids]);
  await db.query('DELETE FROM prod_job_shift_operators WHERE job_id IN (?)', [ids]);
  const [result] = await db.query('DELETE FROM prod_schedule_jobs WHERE id IN (?)', [ids]);
  return result.affectedRows;
};

// Remove a wrongly entered shift entry: the minutes it added come off the job; the saved plan (baseline) is never touched.
const deleteShiftLog = async (jobId, logId, userId) => {
  const [[log]] = await pool.query('SELECT id, minutes_worked FROM prod_job_shift_logs WHERE id = ? AND job_id = ?', [logId, jobId]);
  if (!log) throw fail('Shift entry not found', 404);
  const [[job]] = await pool.query('SELECT status FROM prod_schedule_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found', 404);
  if (job.status === 'DONE') throw fail('This job is already done. Set it back to Running before removing a shift entry');
  await archiveJobs(pool, [jobId], 'SHIFT_ENTRY_DELETED', userId, `Shift entry ${logId}`);
  await pool.query('DELETE FROM prod_job_shift_logs WHERE id = ?', [logId]);
  const [[left]] = await pool.query('SELECT COUNT(*) AS n, MIN(start_at) AS first_start FROM prod_job_shift_logs WHERE job_id = ?', [jobId]);
  await pool.query(
    `UPDATE prod_schedule_jobs
        SET worked_min = GREATEST(COALESCE(worked_min, 0) - ?, 0),
            worked_from = ?,
            status = IF(? = 0 AND status = 'RUNNING' AND GREATEST(COALESCE(worked_min, 0) - ?, 0) = 0, 'PENDING', status)
      WHERE id = ?`,
    [Math.round(Number(log.minutes_worked) || 0), left.n > 0 ? left.first_start : null, left.n, Math.round(Number(log.minutes_worked) || 0), jobId]
  );
  return { ok: true };
};

// Operator of a job in one shift (shiftStart = start of that shift window). operatorId empty -> back to the default.
const setJobShiftOperator = async (jobId, data = {}) => {
  const [[job]] = await pool.query('SELECT id FROM prod_schedule_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found', 404);
  const shiftStart = String(data.shiftStart || '');
  if (!DATETIME_RE.test(shiftStart)) throw fail('Shift start is required');
  if (data.operatorId) {
    await pool.query(
      `INSERT INTO prod_job_shift_operators (job_id, shift_start, operator_id) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE operator_id = VALUES(operator_id)`,
      [jobId, `${shiftStart}:00`, Number(data.operatorId)]
    );
  } else {
    await pool.query('DELETE FROM prod_job_shift_operators WHERE job_id = ? AND shift_start = ?', [jobId, `${shiftStart}:00`]);
  }
  return { ok: true };
};

// Clears everything recorded as actual (status, worked time, actual times / operator, shift entries).
// The job itself and its saved plan (baseline start / end) stay.
const clearActual = async (jobId, userId) => {
  const [[job]] = await pool.query('SELECT id FROM prod_schedule_jobs WHERE id = ?', [jobId]);
  if (!job) throw fail('Job not found', 404);
  await archiveJobs(pool, [jobId], 'ACTUAL_CLEARED', userId);
  await pool.query('DELETE FROM prod_job_shift_logs WHERE job_id = ?', [jobId]);
  await pool.query(
    `UPDATE prod_schedule_jobs
        SET status = 'PENDING', worked_min = 0, worked_from = NULL, actual_min = NULL,
            actual_start = NULL, actual_end = NULL, actual_operator_id = NULL
      WHERE id = ?`,
    [jobId]
  );
  return { ok: true };
};

const addDowntimeReason = async (reason) => {
  const name = String(reason || '').trim().replace(/\s+/g, ' ').slice(0, 150);
  if (!name) throw fail('Enter a reason');
  const [[next]] = await pool.query('SELECT COALESCE(MAX(sort_no), 0) + 1 AS n FROM prod_downtime_reasons');
  // an existing (even hidden) reason with the same name is switched back on instead of duplicated
  await pool.query(
    'INSERT INTO prod_downtime_reasons (reason, sort_no) VALUES (?, ?) ON DUPLICATE KEY UPDATE is_active = 1',
    [name, next.n]
  );
  return { reason: name, reasons: await listDowntimeReasons() };
};

/* ------------------------------------------------------------------ */
/* Work orders -> parts and their operations                           */
/* ------------------------------------------------------------------ */
const listWorkOrders = async (search = '') => {
  const like = `%${String(search).trim()}%`;
  const [rows] = await pool.query(
    `SELECT id, wo_number, item_code, item_name, quantity, status, parent_wo_id, source_type
     FROM work_orders
     WHERE status NOT IN ('COMPLETED', 'CANCELLED')
       AND item_code IS NOT NULL AND item_code <> ''
       AND (wo_number LIKE ? OR item_code LIKE ? OR item_name LIKE ?)
     ORDER BY id DESC
     LIMIT 200`,
    [like, like, like]
  );
  // Scheduling progress per work order (jobs saved before the work-order link existed are matched by part code)
  const [byWo] = await pool.query(
    `SELECT work_order_id AS k, COUNT(*) AS jobs, SUM(status = 'DONE') AS done, SUM(status IN ('RUNNING', 'HOLD')) AS active
     FROM prod_schedule_jobs WHERE work_order_id IS NOT NULL AND execution_type = 'IN_HOUSE' GROUP BY work_order_id`
  );
  const [byPart] = await pool.query(
    `SELECT item_code AS k, COUNT(*) AS jobs, SUM(status = 'DONE') AS done, SUM(status IN ('RUNNING', 'HOLD')) AS active
     FROM prod_schedule_jobs WHERE work_order_id IS NULL AND execution_type = 'IN_HOUSE' GROUP BY item_code`
  );
  const progressOf = (r) => {
    const a = byWo.find((x) => x.k === r.id) || { jobs: 0, done: 0, active: 0 };
    const b = byPart.find((x) => x.k === r.item_code) || { jobs: 0, done: 0, active: 0 };
    const jobs = Number(a.jobs) + Number(b.jobs);
    const done = Number(a.done || 0) + Number(b.done || 0);
    const active = Number(a.active || 0) + Number(b.active || 0);
    // NONE = not planned yet, PLANNED = planned but not started, IN_PROGRESS = running / on hold / partly done, COMPLETED = all jobs done
    const scheduleStatus = !jobs ? 'NONE' : done === jobs ? 'COMPLETED' : active || done ? 'IN_PROGRESS' : 'PLANNED';
    return { jobs, doneJobs: done, activeJobs: active, scheduleStatus };
  };

  return rows.map((r) => ({
    ...progressOf(r),
    id: r.id,
    woNumber: r.wo_number,
    part: r.item_code,
    name: r.item_name || '',
    qty: Number(r.quantity),
    status: r.status,
    parentWoId: r.parent_wo_id || null, // sub-assemblies / parts point to their assembly's work order
    sourceType: r.source_type || ''
  }));
};

const normCode = (v) => String(v || '').toUpperCase().trim();
const planDt = (v) => {
  const m = v ? String(v).match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/) : null;
  return m ? `${m[1]}T${m[2]}:${m[3]}` : null;
};

const getWorkOrderSetups = async (workOrderId) => {
  const [wos] = await pool.query('SELECT id, plan_id, item_code, source_fg, parent_wo_id FROM work_orders WHERE id = ?', [workOrderId]);
  if (!wos.length) throw fail('Work order not found', 404);
  const wo = wos[0];

  const [machines] = await pool.query(
    `SELECT id, workstation_code, workstation_name, COALESCE(NULLIF(workstation_type, ''), 'Other') AS workstation_type FROM workstations`
  );

  // Operations saved on the production plan, used for setup / cycle times and the workstation, matched by name.
  // Edited operations live in production_plan_op_overrides and take priority over production_plan_operations.
  const codes = [normCode(wo.item_code), normCode(wo.source_fg)].filter(Boolean);
  // Part-wise: a part / sub-assembly work order (it has a parent work order) uses only the operations of its own
  // part code; any work order never takes the operations of another item that has its own work order in the plan
  // (SEWGRAP must not get SEWHRAV's operations, the assembly must not get its parts' operations)
  const isChildWo = !!wo.parent_wo_id;
  let otherCodes = new Set();
  if (wo.plan_id) {
    const [planWos] = await pool.query('SELECT item_code FROM work_orders WHERE plan_id = ?', [wo.plan_id]);
    otherCodes = new Set(planWos.map((w) => normCode(w.item_code)).filter((c) => c && c !== normCode(wo.item_code)));
  }
  const forThisItem = (allRows) => {
    const rows = allRows.filter((o) => !otherCodes.has(normCode(o.source_item)));
    if (isChildWo) return rows.filter((o) => normCode(o.source_item) === normCode(wo.item_code));
    const specific = rows.filter((o) => codes.includes(normCode(o.source_item)));
    const generic = rows.filter((o) => !normCode(o.source_item) || normCode(o.source_item) === 'MAIN ITEM');
    return specific.length
      ? [...specific, ...generic.filter((g) => !specific.some((s) => s.operation_name === g.operation_name))]
      : rows;
  };
  let planOps = [];
  let overridesAll = [];
  if (wo.plan_id) {
    const [overrides] = await pool.query(
      `SELECT operation_name, process_type, workstation, cycle_time_min, setup_time_min, source_item, start_at, end_at
       FROM production_plan_op_overrides
       WHERE plan_id = ?
       ORDER BY sort_order ASC, id ASC`,
      [wo.plan_id]
    );
    // the same rows with their plan (lot) number and planned qty, read separately so the query above stays as it was;
    // older databases without these columns simply have no plans
    try {
      const [withLots] = await pool.query(
        `SELECT operation_name, cycle_time_min, setup_time_min, source_item, start_at, end_at, planned_qty, lot_no, op_ref
         FROM production_plan_op_overrides
         WHERE plan_id = ?
         ORDER BY sort_order ASC, id ASC`,
        [wo.plan_id]
      );
      overridesAll = withLots.filter((o) => !o.op_ref);
    } catch (e) {
      if (e.code !== 'ER_BAD_FIELD_ERROR') throw e;
    }
    const [rows] = await pool.query(
      `SELECT operation_name, process_type, workstation, cycle_time_min, setup_time_min, source_item
       FROM production_plan_operations
       WHERE plan_id = ?
       ORDER BY CAST(step_no AS UNSIGNED) ASC, id ASC`,
      [wo.plan_id]
    );
    const ov = forThisItem(overrides);
    const base = forThisItem(rows).filter((o) => !ov.some((x) => String(x.operation_name).trim().toLowerCase() === String(o.operation_name).trim().toLowerCase()));
    planOps = [...ov, ...base];
  }
  const planByName = (name) => planOps.find((o) => String(o.operation_name).trim().toLowerCase() === String(name).trim().toLowerCase());

  // 1. The operations really configured on the work order (its job cards) - includes operations added later
  const [cards] = await pool.query(
    `SELECT jc.operation_name, jc.std_time, jc.time_uom, jc.workstation_id, jc.execution_type, jc.execution_mode,
            op.workstation_id AS op_workstation_id
     FROM job_cards jc
     LEFT JOIN operations op ON op.id = jc.operation_id
     WHERE jc.work_order_id = ?
     ORDER BY jc.id ASC`,
    [workOrderId]
  );

  let raw = cards.map((jc) => {
    const plan = planByName(jc.operation_name);
    const stdMin = Number(jc.std_time || 0) * (String(jc.time_uom || '').toLowerCase().startsWith('h') ? 60 : 1);
    const planCycle = plan ? Number(plan.cycle_time_min || 0) : 0;
    return {
      name: jc.operation_name,
      processType: jc.execution_type || jc.execution_mode || (plan && plan.process_type) || '',
      workstationId: jc.workstation_id || jc.op_workstation_id || null,
      workstationText: plan ? plan.workstation || '' : '',
      cycleMin: planCycle > 0 ? planCycle : stdMin,
      setupMin: plan ? Number(plan.setup_time_min || 0) : 0,
      startAt: plan ? plan.start_at : null,
      endAt: plan ? plan.end_at : null
    };
  });

  // 1b. Operations added for this item in Configure Work Order after its work order was made have no job card yet:
  // they are offered too (only this item's own added operations)
  if (raw.length && overridesAll.length) {
    const inCards = new Set(raw.map((o) => String(o.name || '').trim().toLowerCase()));
    planOps
      .filter((o) => !inCards.has(String(o.operation_name || '').trim().toLowerCase()))
      .forEach((o) => {
        inCards.add(String(o.operation_name || '').trim().toLowerCase());
        raw.push({
          name: o.operation_name,
          processType: o.process_type || '',
          workstationId: null,
          workstationText: o.workstation || '',
          cycleMin: Number(o.cycle_time_min || 0),
          setupMin: Number(o.setup_time_min || 0),
          startAt: o.start_at || null,
          endAt: o.end_at || null
        });
      });
  }

  // 2. No job cards yet: use the plan operations, then the item's saved routing
  if (!raw.length) {
    let source = planOps;
    if (!source.length) {
      const [itemOps] = await pool.query(
        `SELECT o.operation_name, o.operation_type AS process_type, o.workstation, o.cycle_time_min, o.setup_time_min
         FROM order_item_operations o
         JOIN (
           SELECT operation_name, MAX(id) AS max_id
           FROM order_item_operations
           WHERE item_code = ?
           GROUP BY operation_name
         ) latest ON latest.max_id = o.id
         ORDER BY o.id ASC`,
        [wo.item_code]
      );
      source = itemOps;
    }
    raw = source.map((o) => ({
      name: o.operation_name,
      processType: o.process_type || '',
      workstationId: null,
      workstationText: o.workstation || '',
      cycleMin: Number(o.cycle_time_min || 0),
      setupMin: Number(o.setup_time_min || 0),
      startAt: o.start_at || null,
      endAt: o.end_at || null
    }));
  }

  // Quantity already scheduled per operation of this work order.
  // Setups of one operation process the same pieces, so only the plain job or "Setup 1" is counted.
  const [scheduled] = await pool.query(
    // jobs saved before the work-order link existed have no work_order_id: match those by part code
    `SELECT operation_name, SUM(qty) AS qty FROM prod_schedule_jobs
     WHERE work_order_id = ? OR (work_order_id IS NULL AND item_code = ?)
     GROUP BY operation_name`,
    [workOrderId, wo.item_code]
  );
  const plannedQtyFor = (name) =>
    scheduled
      .filter((s) => {
        const op = String(s.operation_name).trim().toLowerCase();
        const n = String(name).trim().toLowerCase();
        return op === n || op === `${n} · setup 1`;
      })
      .reduce((sum, s) => sum + Number(s.qty || 0), 0);

  // Workstations of each operation as set in Operation Master (operations + operation_workstations), matched by name
  const [masterRows] = await pool.query(
    `SELECT o.operation_name, ow.workstation_id
     FROM operations o
     JOIN operation_workstations ow ON ow.operation_id = o.id
     WHERE COALESCE(o.is_active, 1) = 1
     ORDER BY o.id, ow.workstation_id`
  );
  const masterWs = (name) => {
    // "VMC · Setup 2" uses the machines of "VMC" in Operation Master
    const n = String(name || '').replace(/\s*·\s*Setup\s+\d+\s*$/i, '').trim().toLowerCase();
    return [...new Set(masterRows.filter((r) => String(r.operation_name || '').trim().toLowerCase() === n).map((r) => Number(r.workstation_id)))];
  };

  // Plans of an operation made in Configure Work Order (Plan 1, Plan 2 … each with its own qty, start and setups).
  // A plan starts at a row with the plain operation name; its "· Setup N" rows follow. Rows saved before plans
  // existed have no lot_no and get it from that order. Read only: shown so each plan can be scheduled on its own.
  const SETUP_RE = /\s*·\s*Setup\s+\d+\s*$/i;
  // when the plan has more than one work order of this item (an additional plan got its own work order), each work
  // order shows only its own plans: work orders take the planned qty in order (WO 1 = Plan 1, WO 2 = the next plans)
  let woRange = null;
  if (wo.plan_id) {
    const [siblings] = await pool.query(
      'SELECT id, quantity FROM work_orders WHERE plan_id = ? AND item_code = ? ORDER BY id ASC',
      [wo.plan_id, wo.item_code]
    );
    if (siblings.length > 1) {
      let from = 0;
      for (const s of siblings) {
        const q = Number(s.quantity || 0);
        if (Number(s.id) === Number(workOrderId)) { woRange = { from, to: from + q }; break; }
        from += q;
      }
    }
  }
  const inWoRange = (list) => {
    if (!woRange) return list;
    let at = 0;
    return list.filter((p) => {
      const start = at;
      at += p.qty || 0;
      return start >= woRange.from && start < woRange.to;
    });
  };
  const plansOf = (name) => inWoRange(plansOfAll(name));
  const plansOfAll = (name) => {
    const base = String(name || '').trim().toLowerCase();
    if (!base || SETUP_RE.test(name)) return [];
    const rows = forThisItem(overridesAll).filter((o) => String(o.operation_name || '').replace(SETUP_RE, '').trim().toLowerCase() === base);
    const lots = new Map();
    let cur = 0;
    rows.forEach((o) => {
      const head = !SETUP_RE.test(String(o.operation_name || ''));
      const lot = Number(o.lot_no) > 0 ? Number(o.lot_no) : head ? cur + 1 : Math.max(cur, 1);
      cur = Math.max(cur, lot);
      if (!lots.has(lot)) lots.set(lot, []);
      lots.get(lot).push(o);
    });
    const setupNo = (o) => Number((String(o.operation_name || '').match(/Setup\s+(\d+)\s*$/i) || [])[1]) || 1;
    return [...lots.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([lot, list]) => {
        const sorted = [...list].sort((a, b) => setupNo(a) - setupNo(b));
        const head = sorted.find((o) => !SETUP_RE.test(String(o.operation_name || ''))) || sorted[0];
        return {
          lot,
          qty: Number(head.planned_qty) > 0 ? Number(head.planned_qty) : null, // null = the whole work order qty
          startAt: planDt(sorted[0].start_at),
          endAt: planDt(sorted[sorted.length - 1].end_at),
          setups: sorted.map((o) => ({
            cycleMin: Number(o.cycle_time_min || 0),
            setupMin: Number(o.setup_time_min || 0),
            startAt: planDt(o.start_at),
            endAt: planDt(o.end_at)
          }))
        };
      });
  };

  // Configure Work Order shows only the operations added there (BOM operations are hidden); when the plan has such
  // operations, only those are offered here too. A plan without them lists its operations as before.
  const addedBases = new Set(
    forThisItem(overridesAll).map((o) => String(o.operation_name || '').replace(SETUP_RE, '').trim().toLowerCase()).filter(Boolean)
  );
  // when the plan has operations added in Configure Work Order but none for this item, this item has nothing to plan
  // (its job cards copied from another part's operations are not offered)
  const planHasAdded = overridesAll.length > 0;
  // a "· Setup N" row must be one added for this item itself (a job card copied from another part's setups is not offered)
  const addedNames = new Set(forThisItem(overridesAll).map((o) => String(o.operation_name || '').trim().toLowerCase()).filter(Boolean));
  const isPlannedOp = (name) => {
    if (!planHasAdded) return true;
    const n = String(name || '').trim().toLowerCase();
    if (SETUP_RE.test(n)) return addedNames.has(n);
    return addedBases.has(n.replace(SETUP_RE, '').trim());
  };

  const seen = new Set();
  return raw
    .filter((o) => {
      const name = String(o.name || '').trim();
      if (!name || /^(shipment|dispatch)$/i.test(name) || seen.has(name.toLowerCase())) return false;
      if (!isPlannedOp(name)) return false;
      // Sub-Contract / outsourced operations are not machine-scheduled → not offered here
      // (Configure Work Order's process type wins over an older job card made as in-house)
      const planOp = planByName(name.replace(SETUP_RE, '').trim()) || planByName(name);
      if (/out|sub|vendor|job/i.test(String(o.processType || '')) || /sub|out/i.test(String(planOp?.process_type || ''))) return false;
      seen.add(name.toLowerCase());
      return true;
    })
    .map((o) => {
      const ownIds = masterWs(o.name).filter((id) => machines.some((m) => m.id === id));
      const named =
        (ownIds.length ? machines.find((m) => m.id === ownIds[0]) : null) ||
        machines.find((m) => m.id === o.workstationId) ||
        machines.find((m) => String(m.workstation_name).toLowerCase() === String(o.workstationText || '').toLowerCase()) ||
        machines.find((m) => String(m.workstation_code || '').toLowerCase() === String(o.workstationText || '').toLowerCase());
      const outsource = /out|sub|vendor|job/i.test(String(o.processType || ''));
      return {
        name: String(o.name).trim(),
        workstationId: named ? named.id : null,
        workstationIds: ownIds, // machines of this operation in Operation Master (empty = not configured)
        workstationName: named ? named.workstation_name : o.workstationText || '',
        type: outsource ? 'OUTSOURCE' : named ? named.workstation_type : 'Other',
        setupMin: o.setupMin,
        cycleMin: o.cycleMin,
        outsource,
        plannedQty: plannedQtyFor(o.name),
        // planned start / end saved on the production plan (Configure Work Order), 'YYYY-MM-DDTHH:MM' or null
        startAt: planDt(o.startAt),
        endAt: planDt(o.endAt),
        // Plan 1, Plan 2 … of this operation from the production plan (empty when it has none)
        plans: outsource ? [] : plansOf(o.name)
      };
    });
};
// Read only: jobs already scheduled (Production Scheduling) for the work orders of one production plan,
// shown on Configure Work Order as "Job 1, Job 2 …" under each operation.
const getPlanScheduledJobs = async (planId) => {
  const [wos] = await pool.query('SELECT id, wo_number, item_code, quantity FROM work_orders WHERE plan_id = ? ORDER BY id ASC', [planId]);
  if (!wos.length) return { workOrders: [], jobs: [] };
  const [rows] = await pool.query(
    `SELECT j.id, j.work_order_id, j.item_code, j.operation_name, j.qty, j.status, j.execution_type, j.vendor_name,
            w.workstation_name,
            DATE_FORMAT(COALESCE(j.actual_start, j.fixed_start, j.baseline_start), '%Y-%m-%d %H:%i') AS start_at
     FROM prod_schedule_jobs j
     LEFT JOIN workstations w ON w.id = j.workstation_id
     WHERE j.work_order_id IN (?)
     ORDER BY j.id ASC`,
    [wos.map((w) => w.id)]
  );
  return {
    workOrders: wos.map((w) => ({ id: w.id, woNumber: w.wo_number, itemCode: w.item_code, qty: num(w.quantity) })),
    jobs: rows.map((j) => ({
      id: j.id,
      workOrderId: j.work_order_id,
      itemCode: j.item_code,
      operation: j.operation_name,
      qty: num(j.qty),
      status: j.status,
      machine: j.workstation_name || j.vendor_name || '',
      startAt: j.start_at
    }))
  };
};

/* ------------------------------------------------------------------ */
/* Jobs                                                                */
/* ------------------------------------------------------------------ */
const nextSortNo = async (workstationId) => {
  const [rows] = await pool.query('SELECT COALESCE(MAX(sort_no), 0) + 1 AS next FROM prod_schedule_jobs WHERE workstation_id <=> ?', [
    workstationId || null
  ]);
  return rows[0].next;
};

const createJob = async (data, userId) => {
  const itemCode = String(data.part || '').trim();
  const operation = String(data.operation || '').trim();
  const qty = Number(data.qty);
  if (!itemCode || !operation) throw fail('Part and operation are required');
  if (!(qty > 0)) throw fail('Quantity must be greater than zero');

  const outsource = data.executionType === 'OUTSOURCE';
  if (!outsource && !data.machineId) throw fail('Select a machine');

  // Urgent job: starts at `fixedStart` and goes in front of the job it interrupts (`beforeJobId`)
  const urgent = !outsource && !!data.isUrgent;
  if (urgent && !DATETIME_RE.test(String(data.fixedStart || ''))) throw fail('Urgent job: start must be YYYY-MM-DD HH:MM');
  const baselineStart = DATETIME_RE.test(String(data.baselineStart || '')) ? data.baselineStart : null;
  const baselineEnd = DATETIME_RE.test(String(data.baselineEnd || '')) ? data.baselineEnd : null;
  // Start time chosen on the form: the job will not start before it (any in-house job, not only urgent ones)
  const fixedStart = !outsource && DATETIME_RE.test(String(data.fixedStart || '')) ? data.fixedStart : null;

  let sortNo = await nextSortNo(outsource ? null : data.machineId);
  if (urgent && data.beforeJobId) {
    const [before] = await pool.query('SELECT sort_no FROM prod_schedule_jobs WHERE id = ? AND workstation_id = ?', [data.beforeJobId, data.machineId]);
    if (before.length) {
      sortNo = before[0].sort_no;
      await pool.query('UPDATE prod_schedule_jobs SET sort_no = sort_no + 1 WHERE workstation_id = ? AND sort_no >= ?', [data.machineId, sortNo]);
    }
  }
  const [result] = await pool.query(
    `INSERT INTO prod_schedule_jobs
       (is_urgent, fixed_start, baseline_start, baseline_end,
        work_order_id, item_code, part_name, operation_name, execution_type, workstation_id, operator_id, vendor_name,
        qty, setup_min, cycle_min, status, sort_no, due_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
    [
      urgent ? 1 : 0,
      fixedStart,
      outsource ? null : baselineStart,
      outsource ? null : baselineEnd,
      data.workOrderId || null,
      itemCode,
      data.partName || null,
      operation,
      outsource ? 'OUTSOURCE' : 'IN_HOUSE',
      outsource ? null : data.machineId,
      outsource ? null : data.operatorId || null,
      outsource ? data.vendor || null : null,
      qty,
      outsource ? 0 : Number(data.setupMin || 0),
      outsource ? 0 : Number(data.cycleMin || 0),
      sortNo,
      outsource ? data.dueDate || null : null,
      userId || null
    ]
  );
  return { id: result.insertId };
};

const updateJob = async (id, data, userId) => {
  const [rows] = await pool.query('SELECT id, workstation_id, status FROM prod_schedule_jobs WHERE id = ?', [id]);
  if (!rows.length) throw fail('Job not found', 404);

  const sets = [];
  const params = [];

  if ('operatorId' in data) {
    sets.push('operator_id = ?');
    params.push(data.operatorId || null);
  }
  if ('machineId' in data && data.machineId && Number(data.machineId) !== rows[0].workstation_id) {
    sets.push('workstation_id = ?', 'sort_no = ?');
    params.push(data.machineId, await nextSortNo(data.machineId));
  }
  if ('qty' in data) {
    if (!(Number(data.qty) > 0)) throw fail('Quantity must be greater than zero');
    sets.push('qty = ?');
    params.push(Number(data.qty));
  }
  // Edit a planned job: its setup name (e.g. "Milling · Setup 1"), time per piece, setup time and the fixed start time
  if ('operation' in data) {
    const name = String(data.operation || '').trim().slice(0, 150);
    if (!name) throw fail('Operation name is required');
    sets.push('operation_name = ?');
    params.push(name);
  }
  if ('cycleMin' in data) {
    if (!(Number(data.cycleMin) >= 0)) throw fail('Time per piece must be zero or more');
    sets.push('cycle_min = ?');
    params.push(Number(data.cycleMin));
  }
  if ('setupMin' in data) {
    if (!(Number(data.setupMin) >= 0)) throw fail('Setup time must be zero or more');
    sets.push('setup_min = ?');
    params.push(Number(data.setupMin));
  }
  if ('fixedStart' in data) {
    if (data.fixedStart && !DATETIME_RE.test(String(data.fixedStart))) throw fail('Start time must be YYYY-MM-DD HH:MM');
    sets.push('fixed_start = ?');
    params.push(data.fixedStart || null);
  }
  if ('actualMin' in data) {
    if (data.actualMin !== null && !(Number(data.actualMin) >= 0)) throw fail('Actual minutes must be zero or more');
    sets.push('actual_min = ?');
    params.push(data.actualMin === null ? null : Number(data.actualMin));
  }
  if ('status' in data) {
    if (!JOB_STATUSES.includes(data.status)) throw fail('Invalid status');
    sets.push('status = ?');
    params.push(data.status);
  }
  // Original plan time (saved once, never moves afterwards)
  if ('baselineStart' in data || 'baselineEnd' in data) {
    const bs = data.baselineStart || null;
    const be = data.baselineEnd || null;
    if ((bs && !DATETIME_RE.test(String(bs))) || (be && !DATETIME_RE.test(String(be)))) throw fail('Baseline must be YYYY-MM-DD HH:MM');
    sets.push('baseline_start = ?', 'baseline_end = ?');
    params.push(bs, be);
  }
  // What actually happened (saved when the job is marked Done; cleared when it is re-opened)
  if ('actualStart' in data || 'actualEnd' in data) {
    const as = data.actualStart || null;
    const ae = data.actualEnd || null;
    if ((as && !DATETIME_RE.test(String(as))) || (ae && !DATETIME_RE.test(String(ae)))) throw fail('Actual time must be YYYY-MM-DD HH:MM');
    sets.push('actual_start = ?', 'actual_end = ?');
    params.push(as, ae);
  }
  if ('actualOperatorId' in data) {
    sets.push('actual_operator_id = ?');
    params.push(data.actualOperatorId || null);
  }
  // Hold: how long the job already ran, and when that first part started
  if ('workedMin' in data) {
    if (!(Number(data.workedMin) >= 0)) throw fail('Worked minutes must be zero or more');
    sets.push('worked_min = ?');
    params.push(Number(data.workedMin));
  }
  if ('workedFrom' in data) {
    if (data.workedFrom && !DATETIME_RE.test(String(data.workedFrom))) throw fail('Worked-from must be YYYY-MM-DD HH:MM');
    sets.push('worked_from = ?');
    params.push(data.workedFrom || null);
  }
  if ('stage' in data) {
    const stage = Number(data.stage);
    if (!Number.isInteger(stage) || stage < 0 || stage > 10) throw fail('Invalid stage');
    sets.push('outsource_stage = ?');
    params.push(stage);
  }
  if ('dueDate' in data) {
    sets.push('due_date = ?');
    params.push(data.dueDate || null);
  }

  if (!sets.length) return { id };
  if (rows[0].status === 'DONE' && 'status' in data && data.status !== 'DONE') await archiveJobs(pool, [id], 'REOPENED', userId);
  await pool.query(`UPDATE prod_schedule_jobs SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  return { id };
};

const moveJob = async (id, direction) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [jobs] = await connection.query('SELECT id, workstation_id FROM prod_schedule_jobs WHERE id = ? FOR UPDATE', [id]);
    if (!jobs.length) throw fail('Job not found', 404);
    const [siblings] = await connection.query(
      'SELECT id FROM prod_schedule_jobs WHERE workstation_id <=> ? ORDER BY sort_no ASC, id ASC',
      [jobs[0].workstation_id]
    );
    const ids = siblings.map((s) => s.id);
    const from = ids.indexOf(Number(id));
    const to = from + (direction === 'up' ? -1 : 1);
    if (from >= 0 && to >= 0 && to < ids.length) {
      [ids[from], ids[to]] = [ids[to], ids[from]];
    }
    for (let i = 0; i < ids.length; i += 1) {
      await connection.query('UPDATE prod_schedule_jobs SET sort_no = ? WHERE id = ?', [i + 1, ids[i]]);
    }
    await connection.commit();
    return { id };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const deleteJob = async (id, userId) => {
  await removeJobs(pool, [id], 'DELETED', userId);
  return { success: true };
};

// Clears the machine queue: removes ALL in-house jobs (finished ones too) of one machine or of every machine,
// with their shift records, so the day plan starts empty again
const resetQueue = async (machineId, userId) => {
  const params = [];
  let where = "execution_type = 'IN_HOUSE'";
  if (machineId) {
    where += ' AND workstation_id = ?';
    params.push(machineId);
  }
  const [jobs] = await pool.query(`SELECT id FROM prod_schedule_jobs WHERE ${where}`, params);
  const ids = jobs.map((j) => j.id);
  return { deleted: await removeJobs(pool, ids, 'QUEUE_RESET', userId) };
};
/* ------------------------------------------------------------------ */
/* Downtime                                                            */
/* ------------------------------------------------------------------ */
const createDowntime = async (data, userId) => {
  if (!data.machineId) throw fail('Select a machine');
  if (!DATETIME_RE.test(String(data.startAt || '')) || !DATETIME_RE.test(String(data.endAt || ''))) {
    throw fail('Start and end must be YYYY-MM-DD HH:MM');
  }
  if (data.endAt <= data.startAt) throw fail('End must be after start');
  const [result] = await pool.query(
    `INSERT INTO prod_machine_downtime (workstation_id, start_at, end_at, reason, is_planned, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [data.machineId, data.startAt, data.endAt, data.reason || null, data.planned ? 1 : 0, userId || null]
  );
  return { id: result.insertId };
};

const deleteDowntime = async (id) => {
  await pool.query('DELETE FROM prod_machine_downtime WHERE id = ?', [id]);
  return { success: true };
};

/* ------------------------------------------------------------------ */
/* Shifts                                                              */
/* ------------------------------------------------------------------ */
const updateShift = async (id, data) => {
  const [rows] = await pool.query('SELECT id FROM prod_shifts WHERE id = ?', [id]);
  if (!rows.length) throw fail('Shift not found', 404);
  const start = normalizeTime(data.start, 'Start time');
  const end = normalizeTime(data.end, 'End time');
  const breakStart = normalizeTime(data.breakStart, 'Break start', false);
  const breakEnd = normalizeTime(data.breakEnd, 'Break end', false);
  if ((breakStart && !breakEnd) || (!breakStart && breakEnd)) throw fail('Give both break start and break end, or neither');
  await pool.query('UPDATE prod_shifts SET start_time = ?, end_time = ?, break_start = ?, break_end = ? WHERE id = ?', [
    start,
    end,
    breakStart,
    breakEnd,
    id
  ]);
  return { id };
};

const setShiftOperator = async (shiftId, data) => {
  if (!data.machineId) throw fail('Select a machine');
  const [rows] = await pool.query('SELECT id FROM prod_shifts WHERE id = ?', [shiftId]);
  if (!rows.length) throw fail('Shift not found', 404);
  await pool.query(
    `INSERT INTO prod_shift_operators (shift_id, workstation_id, user_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id)`,
    [shiftId, data.machineId, data.userId || null]
  );
  return { success: true };
};

module.exports = {
  addDowntimeReason,
  addShiftLog,
  deleteShiftLog,
  clearActual,
  setJobShiftOperator,
  listDowntimeReasons,
  getBoard,
  listWorkOrders,
  getWorkOrderSetups,
  getPlanScheduledJobs,
  createJob,
  updateJob,
  moveJob,
  deleteJob,
  removeJobs,
  resetQueue,
  createDowntime,
  deleteDowntime,
  updateShift,
  setShiftOperator
};
