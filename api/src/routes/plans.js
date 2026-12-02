const express = require('express');
const { query, getClient } = require('../db');
const { createPlanSchema, addTaskToPlanSchema, freezePlanSchema } = require('../validation');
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

// Get plans (optionally filter by date)
router.get('/', requireAuth, async (req, res) => {
  const { date } = req.query;
  let whereClause = 'WHERE dp.user_id = $1';
  const params = [req.user.id];
  if (date) {
    whereClause += ' AND dp.plan_date = $2';
    params.push(date);
  }
  const result = await query(
    `SELECT dp.*,
            (SELECT COUNT(*) FROM plan_tasks pt WHERE pt.user_id = dp.user_id AND pt.plan_id = dp.id) as task_count
     FROM daily_plans dp
     ${whereClause}
     ORDER BY dp.plan_date DESC, dp.revision DESC`,
    params
  );
  res.json({ plans: result.rows });
});

// Get the latest plan for the user's local date, including its tasks.
router.get('/today', requireAuth, async (req, res, next) => {
  try {
    const planRes = await query(
      `SELECT * FROM daily_plans
       WHERE user_id = $1
         AND plan_date = (CURRENT_TIMESTAMP AT TIME ZONE $2)::date
       ORDER BY revision DESC
       LIMIT 1`,
      [req.user.id, req.user.time_zone]
    );
    if (planRes.rows.length === 0) {
      return res.json({ plan: null });
    }

    const plan = planRes.rows[0];
    const tasksRes = await query(
      `SELECT pt.*, t.title AS task_title, t.status, t.version, p.name AS project_name
       FROM plan_tasks pt
       JOIN tasks t ON t.user_id = pt.user_id AND t.id = pt.task_id
       LEFT JOIN projects p ON p.user_id = t.user_id AND p.id = t.project_id
       WHERE pt.user_id = $1 AND pt.plan_id = $2
       ORDER BY pt.position ASC`,
      [req.user.id, plan.id]
    );
    return res.json({ plan: { ...plan, tasks: tasksRes.rows } });
  } catch (error) {
    return next(error);
  }
});

// Get plan with tasks
router.get('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const planRes = await query(
    `SELECT * FROM daily_plans WHERE user_id = $1 AND id = $2`,
    [req.user.id, id]
  );
  if (planRes.rows.length === 0) {
    return res.status(404).json({ error: 'Plan not found' });
  }
  const plan = planRes.rows[0];

  const tasksRes = await query(
    `SELECT pt.*, t.title, t.status, t.estimate_minutes as current_estimate
     FROM plan_tasks pt
     JOIN tasks t ON t.user_id = pt.user_id AND t.id = pt.task_id
     WHERE pt.user_id = $1 AND pt.plan_id = $2
     ORDER BY pt.position ASC`,
    [req.user.id, id]
  );

  res.json({ plan, tasks: tasksRes.rows });
});

// Create new plan
router.post('/', requireAuth, async (req, res) => {
  const parsed = createPlanSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { plan_date } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Get next revision number
    const revRes = await client.query(
      `SELECT COALESCE(MAX(revision), 0) + 1 as next_rev
       FROM daily_plans WHERE user_id = $1 AND plan_date = $2`,
      [req.user.id, plan_date]
    );
    const revision = revRes.rows[0].next_rev;

    const result = await client.query(
      `INSERT INTO daily_plans (user_id, plan_date, revision)
       VALUES ($1, $2, $3) RETURNING *`,
      [req.user.id, plan_date, revision]
    );

    await client.query('COMMIT');
    res.status(201).json({ plan: result.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Add task to plan
router.post('/:planId/tasks', requireAuth, async (req, res) => {
  const { planId } = req.params;
  const parsed = addTaskToPlanSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { task_id, position } = parsed.data;

  // Verify plan ownership and not frozen
  const planRes = await query(
    `SELECT * FROM daily_plans WHERE user_id = $1 AND id = $2`,
    [req.user.id, planId]
  );
  if (planRes.rows.length === 0) {
    return res.status(404).json({ error: 'Plan not found' });
  }
  if (planRes.rows[0].frozen_at) {
    return res.status(400).json({ error: 'Cannot modify frozen plan' });
  }

  // Verify task ownership
  const taskRes = await query(
    `SELECT * FROM tasks WHERE user_id = $1 AND id = $2`,
    [req.user.id, task_id]
  );
  if (taskRes.rows.length === 0) {
    return res.status(404).json({ error: 'Task not found' });
  }

  const task = taskRes.rows[0];

  const result = await query(
    `INSERT INTO plan_tasks (user_id, plan_id, task_id, position, copied_estimate_minutes)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [req.user.id, planId, task_id, position, task.estimate_minutes]
  );

  res.status(201).json({ plan_task: result.rows[0] });
});

// Remove a task from an editable plan.
router.delete('/:planId/tasks/:taskId', requireAuth, async (req, res) => {
  const { planId, taskId } = req.params;
  const planRes = await query(
    `SELECT frozen_at FROM daily_plans WHERE user_id = $1 AND id = $2`,
    [req.user.id, planId]
  );
  if (planRes.rows.length === 0) {
    return res.status(404).json({ error: 'Plan not found' });
  }
  if (planRes.rows[0].frozen_at) {
    return res.status(400).json({ error: 'Cannot modify frozen plan' });
  }

  const result = await query(
    `DELETE FROM plan_tasks WHERE user_id = $1 AND plan_id = $2 AND task_id = $3 RETURNING task_id`,
    [req.user.id, planId, taskId]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Task is not in this plan' });
  }
  res.json({ success: true });
});

// Freeze plan (trigger prevents unfreezing)
router.post('/:id/freeze', requireAuth, async (req, res) => {
  const { id } = req.params;
  const parsed = freezePlanSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  if (parsed.data.plan_id && parsed.data.plan_id !== id) {
    return res.status(400).json({ error: 'Plan ID mismatch' });
  }

  const result = await query(
    `UPDATE daily_plans SET frozen_at = NOW() WHERE user_id = $1 AND id = $2 AND frozen_at IS NULL RETURNING *`,
    [req.user.id, id]
  );
  if (result.rows.length === 0) {
    return res.status(404).json({ error: 'Plan not found or already frozen' });
  }
  res.json({ plan: result.rows[0] });
});

// Get first (original) plan for a date (for completion report)
router.get('/original/:date', requireAuth, async (req, res) => {
  const { date } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'Invalid date format. Expected YYYY-MM-DD.' });
  }
  const result = await query(
    `SELECT * FROM daily_plans
     WHERE user_id = $1 AND plan_date = $2
     ORDER BY revision ASC
     LIMIT 1`,
    [req.user.id, date]
  );
  if (result.rows.length === 0) {
    return res.json({ plan: null });
  }
  res.json({ plan: result.rows[0] });
});

module.exports = router;
