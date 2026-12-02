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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  const zone = DateTime.local().setZone(userTimeZone).isValid ? userTimeZone : 'UTC';
  const dt = DateTime.fromISO(dateStr, { zone }).startOf('day');
  if (!dt.isValid) return null;
  const start = dt.toUTC().toISO();
  const end = dt.plus({ days: 1 }).toUTC().toISO();
  return { start, end, localDate: dt.toISODate(), zone };
}

// Helper: Merge overlapping intervals clipped to [boundStartMs, boundEndMs]
function calculateMergedMinutes(segments, boundStartMs, boundEndMs) {
  const intervals = segments
    .filter(s => s.ended_at)
    .map(s => ({
      start: Math.max(new Date(s.started_at).getTime(), boundStartMs),
      end: Math.min(new Date(s.ended_at).getTime(), boundEndMs),
    }))
    .filter(iv => iv.end > iv.start)
    .sort((a, b) => a.start - b.start);

  const merged = [];
  for (const iv of intervals) {
    if (merged.length === 0 || iv.start > merged[merged.length - 1].end) {
      merged.push({ ...iv });
    } else {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, iv.end);
    }
  }
  return Math.round(merged.reduce((sum, iv) => sum + (iv.end - iv.start) / 60000, 0));
}

// Daily Dashboard Report
router.get('/daily/:date', requireAuth, async (req, res) => {
  const { date } = req.params;
  const bounds = getDayBounds(req.user.time_zone, date);
  if (!bounds) {
    return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
  }
  const { start, end, localDate, zone } = bounds;
  const boundStartMs = Date.parse(start);
  const boundEndMs = Date.parse(end);

  // 1. Recorded focus segments overlapping the day
  const segmentsRes = await query(
    `SELECT ws.started_at, ws.ended_at, fs.task_id, t.title as task_title
     FROM work_segments ws
     JOIN focus_sessions fs ON fs.user_id = ws.user_id AND fs.id = ws.session_id
     JOIN tasks t ON t.user_id = fs.user_id AND t.id = fs.task_id
     WHERE ws.user_id = $1 AND ws.started_at < $3 AND ws.ended_at > $2
     ORDER BY ws.started_at`,
    [req.user.id, start, end]
  );

  // Calculate recorded work (union of intervals)
  const recordedMinutes = calculateMergedMinutes(segmentsRes.rows, boundStartMs, boundEndMs);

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
          start: { $lt: new Date(end) },
          $or: [
            { end: { $gt: new Date(start) } },
            { end: null, start: { $gte: new Date(start) } },
          ],
          type: 'interval',
          state: { $in: ['active', 'idle'] },
        })
        .toArray();

      for (const e of events) {
        const rawStart = DateTime.fromJSDate(e.start, { zone });
        const rawEnd = e.end ? DateTime.fromJSDate(e.end, { zone }) : rawStart.plus({ minutes: 1 });
        const sMs = Math.max(rawStart.toMillis(), boundStartMs);
        const eMs = Math.min(rawEnd.toMillis(), boundEndMs);
        if (eMs <= sMs) continue;

        const duration = (eMs - sMs) / 60000;
        const localStart = DateTime.fromMillis(sMs, { zone });

        if (e.state === 'active') {
          browserActiveMinutes += duration;
          hourlyActivity[localStart.hour] += duration;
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
    const taskIdSet = new Set(planTasksRes.rows.map(r => r.id));
    const planSegments = segmentsRes.rows.filter(s => taskIdSet.has(s.task_id));
    const totalRecorded = calculateMergedMinutes(planSegments, boundStartMs, boundEndMs);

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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
  }
  const zone = DateTime.local().setZone(req.user.time_zone).isValid ? req.user.time_zone : 'UTC';
  const parsed = DateTime.fromISO(date, { zone });
  if (!parsed.isValid) {
    return res.status(400).json({ error: 'Invalid date.' });
  }

  const dt = parsed.startOf('week');
  const weekStart = dt.toUTC().toISO();
  const weekEnd = dt.plus({ weeks: 1 }).toUTC().toISO();

  const segRes = await query(
    `SELECT ws.started_at, ws.ended_at
     FROM work_segments ws
     WHERE ws.user_id = $1 AND ws.started_at < $3 AND ws.ended_at > $2
     ORDER BY ws.started_at`,
    [req.user.id, weekStart, weekEnd]
  );

  const daily = [];
  for (let i = 0; i < 7; i++) {
    const day = dt.plus({ days: i });
    const bounds = getDayBounds(zone, day.toISODate());
    const recordedMinutes = calculateMergedMinutes(
      segRes.rows,
      Date.parse(bounds.start),
      Date.parse(bounds.end)
    );
    daily.push({
      date: day.toISODate(),
      recorded_minutes: recordedMinutes,
    });
  }

  res.json({ week_start: dt.toISODate(), daily });
});

module.exports = router;
