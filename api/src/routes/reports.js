const express = require('express');
const { query } = require('../db');
const { DateTime } = require('luxon');
const { hashToken } = require('../security');

const router = express.Router();

async function requireAuth(req, res, next) {
  const token = req.cookies?.session_token;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });

  const tokenHash = hashToken(token);
  const resUser = await query(
    `SELECT u.id, u.time_zone FROM users u
     JOIN auth_sessions s ON s.user_id = u.id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [tokenHash]
  );
  if (resUser.rows.length === 0) {
    return res.status(401).json({ error: 'Session expired' });
  }
  req.user = resUser.rows[0];
  next();
}

// Helper: Get day boundaries in user's timezone
function getDayBounds(userTimeZone, dateStr) {
  const dt = DateTime.fromISO(dateStr, { zone: userTimeZone }).startOf('day');
  const start = dt.toUTC().toISO();
  const end = dt.plus({ days: 1 }).toUTC().toISO();
  return { start, end, localDate: dt.toISODate() };
}

// Daily Dashboard Report
router.get('/daily/:date', requireAuth, async (req, res) => {
  const { date } = req.params;
  const { start, end, localDate } = getDayBounds(req.user.time_zone, date);

  // 1. Recorded focus segments
  const segmentsRes = await query(
    `SELECT ws.started_at, ws.ended_at, fs.task_id, t.title as task_title
     FROM work_segments ws
     JOIN focus_sessions fs ON fs.user_id = ws.user_id AND fs.id = ws.session_id
     JOIN tasks t ON t.user_id = fs.user_id AND t.id = fs.task_id
     WHERE ws.user_id = $1 AND ws.started_at >= $2 AND ws.started_at < $3
     ORDER BY ws.started_at`,
    [req.user.id, start, end]
  );

  // Calculate recorded work (union of intervals)
  let recordedMinutes = 0;
  const intervals = segmentsRes.rows
    .filter(s => s.ended_at)
    .map(s => ({
      start: DateTime.fromISO(s.started_at.toISOString()),
      end: DateTime.fromISO(s.ended_at.toISOString()),
    }))
    .sort((a, b) => a.start - b.start);

  // Merge overlapping intervals
  const merged = [];
  for (const iv of intervals) {
    if (merged.length === 0 || iv.start > merged[merged.length - 1].end) {
      merged.push({ ...iv });
    } else {
      merged[merged.length - 1].end = DateTime.max(merged[merged.length - 1].end, iv.end);
    }
  }
  recordedMinutes = Math.round(
    merged.reduce((sum, iv) => sum + iv.end.diff(iv.start, 'minutes').minutes, 0)
  );

  // 2. Browser activity from MongoDB (if available)
  let browserActiveMinutes = 0;
  let browserIdleMinutes = 0;
  let hourlyActivity = Array(24).fill(0);
  let domainTotals = {};

  try {
    const { connectMongo, getMongo } = require('../db');
    await connectMongo();
    const mongoDb = getMongo();
    if (mongoDb) {
      const events = await mongoDb.collection('activity_events')
        .find({
          user_id: req.user.id,
          start: { $gte: new Date(start), $lt: new Date(end) },
          type: 'interval',
          state: { $in: ['active', 'idle'] },
        })
        .toArray();

      for (const e of events) {
        const s = DateTime.fromJSDate(e.start);
        const eEnd = e.end ? DateTime.fromJSDate(e.end) : s.plus({ minutes: 1 });
        const duration = eEnd.diff(s, 'minutes').minutes;

        if (e.state === 'active') {
          browserActiveMinutes += duration;
          const hour = s.hour;
          hourlyActivity[hour] += duration;
          if (e.domain) {
            domainTotals[e.domain] = (domainTotals[e.domain] || 0) + duration;
          }
        } else {
          browserIdleMinutes += duration;
        }
      }
    }
  } catch (err) {
    console.warn('MongoDB query failed, reporting SQL-only:', err.message);
  }

  browserActiveMinutes = Math.round(browserActiveMinutes);
  browserIdleMinutes = Math.round(browserIdleMinutes);
  hourlyActivity = hourlyActivity.map(m => Math.round(m));
  Object.keys(domainTotals).forEach(k => domainTotals[k] = Math.round(domainTotals[k]));

  // 3. Check-ins
  const checkinsRes = await query(
    `SELECT * FROM checkins
     WHERE user_id = $1 AND created_at >= $2 AND created_at < $3
     ORDER BY created_at`,
    [req.user.id, start, end]
  );

  let highestStress = null;
  let lowestFocus = null;
  for (const c of checkinsRes.rows) {
    if (c.stress_rating !== null) {
      if (highestStress === null || c.stress_rating > highestStress.value) {
        highestStress = { value: c.stress_rating, time: c.created_at };
      }
    }
    if (c.focus_rating !== null) {
      if (lowestFocus === null || c.focus_rating < lowestFocus.value) {
        lowestFocus = { value: c.focus_rating, time: c.created_at };
      }
    }
  }

  // 4. Original plan completion (first revision of the day)
  const planRes = await query(
    `SELECT dp.id, dp.frozen_at
     FROM daily_plans dp
     WHERE dp.user_id = $1 AND dp.plan_date = $2
     ORDER BY dp.revision ASC
     LIMIT 1`,
    [req.user.id, localDate]
  );

  let planCompletion = { total_planned: 0, total_recorded: 0, completed_tasks: 0, total_tasks: 0 };

  if (planRes.rows.length > 0 && planRes.rows[0].frozen_at) {
    const plan = planRes.rows[0];
    const planTasksRes = await query(
      `SELECT pt.copied_estimate_minutes, t.status, t.id
       FROM plan_tasks pt
       JOIN tasks t ON t.user_id = pt.user_id AND t.id = pt.task_id
       WHERE pt.user_id = $1 AND pt.plan_id = $2`,
      [req.user.id, plan.id]
    );

    let totalPlanned = 0;
    let completedCount = 0;
    for (const pt of planTasksRes.rows) {
      totalPlanned += pt.copied_estimate_minutes;
      if (pt.status === 'completed') completedCount++;
    }

    // Recorded work for tasks in this plan
    const taskIds = planTasksRes.rows.map(r => r.id);
    let totalRecorded = 0;
    if (taskIds.length > 0) {
      const placeholders = taskIds.map((_, i) => `$${i + 4}`).join(',');
      const recordedRes = await query(
        `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (ws.ended_at - ws.started_at))), 0) as total_seconds
         FROM work_segments ws
         JOIN focus_sessions fs ON fs.user_id = ws.user_id AND fs.id = ws.session_id
         WHERE ws.user_id = $1 AND ws.started_at >= $2 AND ws.started_at < $3
           AND fs.task_id IN (${placeholders})`,
        [req.user.id, start, end, ...taskIds]
      );
      totalRecorded = Math.round(recordedRes.rows[0].total_seconds / 60);
    }

    planCompletion = {
      total_planned: totalPlanned,
      total_recorded: totalRecorded,
      completed_tasks: completedCount,
      total_tasks: planTasksRes.rows.length,
    };
  }

  // 5. Postponement count
  const postponeRes = await query(
    `SELECT COUNT(*) as count FROM task_events
     WHERE user_id = $1 AND event_type = 'postponed'
     AND created_at >= $2 AND created_at < $3`,
    [req.user.id, start, end]
  );

  res.json({
    date: localDate,
    recorded_work_minutes: recordedMinutes,
    browser_active_minutes: browserActiveMinutes,
    browser_idle_minutes: browserIdleMinutes,
    hourly_activity: hourlyActivity,
    domain_totals: domainTotals,
    checkins: checkinsRes.rows,
    highest_stress: highestStress,
    lowest_focus: lowestFocus,
    plan_completion: planCompletion,
    postponements: parseInt(postponeRes.rows[0].count),
    note: 'Browser data may be unavailable if extension not paired or consent not granted.',
  });
});

// Weekly summary
router.get('/weekly/:date', requireAuth, async (req, res) => {
  const { date } = req.params;
  const dt = DateTime.fromISO(date, { zone: req.user.time_zone }).startOf('week');
  const weekStart = dt.toUTC().toISO();
  const weekEnd = dt.plus({ weeks: 1 }).toUTC().toISO();

  const daily = [];
  for (let i = 0; i < 7; i++) {
    const day = dt.plus({ days: i });
    const { start, end } = getDayBounds(req.user.time_zone, day.toISODate());

    const segRes = await query(
      `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (ws.ended_at - ws.started_at))), 0) as seconds
       FROM work_segments ws
       WHERE ws.user_id = $1 AND ws.started_at >= $2 AND ws.started_at < $3 AND ws.ended_at IS NOT NULL`,
      [req.user.id, start, end]
    );
    daily.push({
      date: day.toISODate(),
      recorded_minutes: Math.round(segRes.rows[0].seconds / 60),
    });
  }

  res.json({ week_start: dt.toISODate(), daily });
});

module.exports = router;
