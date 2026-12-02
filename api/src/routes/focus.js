const express = require('express');
const { query, getClient, connectMongo, getMongo } = require('../db');
const { startFocusSchema, pauseFocusSchema, resumeFocusSchema, finishFocusSchema, createCheckpointSchema } = require('../validation');
const { hashToken } = require('../security');

const router = express.Router();

// Non-blocking mirror of pending outbox events to MongoDB
async function flushOutboxEvents() {
  try {
    await connectMongo();
    const mongoDb = getMongo();
    if (!mongoDb) return;

    const pending = await query(
      `SELECT id, user_id, task_event_id, payload, created_at
       FROM outbox_events
       WHERE processed = FALSE
       ORDER BY created_at ASC
       LIMIT 50`
    );
    if (pending.rows.length === 0) return;

    const ops = pending.rows.map((row) => ({
      updateOne: {
        filter: { outbox_id: row.id },
        update: {
          $setOnInsert: {
            outbox_id: row.id,
            user_id: row.user_id,
            task_event_id: row.task_event_id,
            payload: row.payload,
            created_at: row.created_at,
          },
        },
        upsert: true,
      },
    }));
    await mongoDb.collection('task_events').bulkWrite(ops, { ordered: false });

    const ids = pending.rows.map((r) => r.id);
    await query(
      `UPDATE outbox_events SET processed = TRUE, processed_at = NOW() WHERE id = ANY($1::uuid[])`,
      [ids]
    );
  } catch (err) {
    console.warn('Outbox flush skipped:', err.message);
  }
}

// Middleware to authenticate user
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

// Get current active/paused session for user
router.get('/current', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT fs.*, t.title as task_title
     FROM focus_sessions fs
     JOIN tasks t ON t.user_id = fs.user_id AND t.id = fs.task_id
     WHERE fs.user_id = $1 AND fs.state IN ('active', 'paused')
     ORDER BY fs.created_at DESC
     LIMIT 1`,
    [req.user.id]
  );

  if (result.rows.length === 0) {
    return res.json({ session: null });
  }

  const session = result.rows[0];

  // Get work segments
  const segmentsRes = await query(
    `SELECT * FROM work_segments
     WHERE user_id = $1 AND session_id = $2
     ORDER BY started_at ASC`,
    [req.user.id, session.id]
  );

  res.json({ session: { ...session, segments: segmentsRes.rows } });
});

// Get focus history
router.get('/history', requireAuth, async (req, res) => {
  const result = await query(
    `SELECT fs.*, t.title as task_title, COUNT(ws.id)::int as segment_count,
            COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(ws.ended_at, NOW()) - ws.started_at))), 0) as total_seconds
     FROM focus_sessions fs
     JOIN tasks t ON t.user_id = fs.user_id AND t.id = fs.task_id
     LEFT JOIN work_segments ws ON ws.user_id = fs.user_id AND ws.session_id = fs.id
     WHERE fs.user_id = $1
     GROUP BY fs.user_id, fs.id, t.title
     ORDER BY fs.created_at DESC
     LIMIT 50`,
    [req.user.id]
  );
  res.json({ sessions: result.rows });
});

// Start focus session with concurrency control
router.post('/start', requireAuth, async (req, res) => {
  const parsed = startFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { task_id, target_duration_minutes, request_key } = parsed.data;

  // Verify task ownership
  const taskRes = await query(
    'SELECT * FROM tasks WHERE user_id = $1 AND id = $2',
    [req.user.id, task_id]
  );
  if (taskRes.rows.length === 0) {
    return res.status(404).json({ error: 'Task not found' });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Acquire advisory lock for this user (prevents concurrent session creation)
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`focus_start_${req.user.id}`]);

    // Check for duplicate request key first (idempotency scoped to user)
    const duplicate = await client.query(
      `SELECT * FROM focus_sessions WHERE user_id = $1 AND request_key = $2`,
      [req.user.id, request_key]
    );
    if (duplicate.rows.length > 0) {
      const dupSession = duplicate.rows[0];
      const dupSegments = await client.query(
        `SELECT * FROM work_segments WHERE user_id = $1 AND session_id = $2 ORDER BY started_at ASC`,
        [req.user.id, dupSession.id]
      );
      await client.query('COMMIT');
      return res.json({ session: { ...dupSession, segments: dupSegments.rows }, duplicate: true });
    }

    // Check if user already has an unfinished session (enforced by partial unique index too)
    const existing = await client.query(
      `SELECT * FROM focus_sessions
       WHERE user_id = $1 AND state IN ('active', 'paused')
       LIMIT 1`,
      [req.user.id]
    );
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Finish your current focus session first',
        session: existing.rows[0],
      });
    }

    // Update task status and first_start_at if needed
    const task = taskRes.rows[0];
    await client.query(
      `UPDATE tasks
       SET status = $1, first_start_at = COALESCE(first_start_at, $2),
           updated_at = NOW(), version = version + 1
       WHERE user_id = $3 AND id = $4`,
      ['in_progress', new Date(), req.user.id, task_id]
    );

    // Create focus session
    const sessionRes = await client.query(
      `INSERT INTO focus_sessions (user_id, task_id, target_duration_minutes, state, request_key)
       VALUES ($1, $2, $3, 'active', $4)
       RETURNING *`,
      [req.user.id, task_id, target_duration_minutes, request_key]
    );
    const session = sessionRes.rows[0];

    // Create first work segment
    const segmentRes = await client.query(
      `INSERT INTO work_segments (user_id, session_id, started_at)
       VALUES ($1, $2, NOW())
       RETURNING *`,
      [req.user.id, session.id]
    );
    const segment = segmentRes.rows[0];

    // Record history event
    const taskEventRes = await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'started', $3, $4)
       RETURNING id`,
      [req.user.id, task_id, JSON.stringify({ status: task.status }), JSON.stringify({ status: 'in_progress' })]
    );

    // Create outbox event for MongoDB mirror
    await client.query(
      `INSERT INTO outbox_events (user_id, task_event_id, payload)
       VALUES ($1, $2, $3)`,
      [req.user.id, taskEventRes.rows[0].id, JSON.stringify({ type: 'focus_started', session_id: session.id })]
    );

    await client.query('COMMIT');
    flushOutboxEvents().catch(() => {});

    res.status(201).json({ session: { ...session, segments: [segment] } });
  } catch (e) {
    await client.query('ROLLBACK');
    if (e.code === '23505' && e.constraint === 'idx_user_single_unfinished_session') {
      return res.status(409).json({ error: 'Finish your current focus session first' });
    }
    throw e;
  } finally {
    client.release();
  }
});

// Pause focus session
router.post('/pause', requireAuth, async (req, res) => {
  const parsed = pauseFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { session_id, request_key } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`focus_pause_${req.user.id}`]);

    const sessionRes = await client.query(
      `SELECT * FROM focus_sessions WHERE user_id = $1 AND id = $2 AND request_key = $3 FOR UPDATE`,
      [req.user.id, session_id, request_key]
    );
    if (sessionRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Session not found or invalid request key' });
    }
    const session = sessionRes.rows[0];

    if (session.state !== 'active') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Session is not active' });
    }

    // Close current work segment
    await client.query(
      `UPDATE work_segments SET ended_at = NOW()
       WHERE user_id = $1 AND session_id = $2 AND ended_at IS NULL`,
      [req.user.id, session_id]
    );

    // Update session state
    await client.query(
      `UPDATE focus_sessions SET state = 'paused' WHERE user_id = $1 AND id = $2`,
      [req.user.id, session_id]
    );

    // Record history event
    await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'paused', $3, $4)`,
      [req.user.id, session.task_id, JSON.stringify({ state: 'active' }), JSON.stringify({ state: 'paused' })]
    );

    const segmentsRes = await client.query(
      `SELECT * FROM work_segments WHERE user_id = $1 AND session_id = $2 ORDER BY started_at ASC`,
      [req.user.id, session_id]
    );

    await client.query('COMMIT');
    res.json({ success: true, segments: segmentsRes.rows });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Resume focus session
router.post('/resume', requireAuth, async (req, res) => {
  const parsed = resumeFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { session_id, request_key } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`focus_resume_${req.user.id}`]);

    const sessionRes = await client.query(
      `SELECT * FROM focus_sessions WHERE user_id = $1 AND id = $2 AND request_key = $3 FOR UPDATE`,
      [req.user.id, session_id, request_key]
    );
    if (sessionRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Session not found or invalid request key' });
    }
    const session = sessionRes.rows[0];

    if (session.state !== 'paused') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Session is not paused' });
    }

    // Check no other unfinished session exists
    const otherRes = await client.query(
      `SELECT 1 FROM focus_sessions
       WHERE user_id = $1 AND state IN ('active', 'paused') AND id != $2`,
      [req.user.id, session_id]
    );
    if (otherRes.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Another unfinished session exists' });
    }

    // Create new work segment
    await client.query(
      `INSERT INTO work_segments (user_id, session_id, started_at)
       VALUES ($1, $2, NOW())`,
      [req.user.id, session_id]
    );

    // Update session state
    await client.query(
      `UPDATE focus_sessions SET state = 'active' WHERE user_id = $1 AND id = $2`,
      [req.user.id, session_id]
    );

    // Record history event
    await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'resumed', $3, $4)`,
      [req.user.id, session.task_id, JSON.stringify({ state: 'paused' }), JSON.stringify({ state: 'active' })]
    );

    const segmentsRes = await client.query(
      `SELECT * FROM work_segments WHERE user_id = $1 AND session_id = $2 ORDER BY started_at ASC`,
      [req.user.id, session_id]
    );

    await client.query('COMMIT');
    res.json({ success: true, segments: segmentsRes.rows });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Finish focus session
router.post('/finish', requireAuth, async (req, res) => {
  const parsed = finishFocusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { session_id, request_key } = parsed.data;

  const client = await getClient();
  try {
    await client.query('BEGIN');

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`focus_finish_${req.user.id}`]);

    const sessionRes = await client.query(
      `SELECT fs.*, t.title as task_title FROM focus_sessions fs
       JOIN tasks t ON t.user_id = fs.user_id AND t.id = fs.task_id
       WHERE fs.user_id = $1 AND fs.id = $2 AND fs.request_key = $3 FOR UPDATE`,
      [req.user.id, session_id, request_key]
    );
    if (sessionRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Session not found or invalid request key' });
    }
    const session = sessionRes.rows[0];

    if (session.state === 'completed') {
      await client.query('COMMIT');
      return res.json({ success: true, task_title: session.task_title, duplicate: true });
    }
    if (session.state === 'abandoned') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Session was abandoned' });
    }

    // Close current work segment
    await client.query(
      `UPDATE work_segments SET ended_at = NOW()
       WHERE user_id = $1 AND session_id = $2 AND ended_at IS NULL`,
      [req.user.id, session_id]
    );

    // Update session state
    await client.query(
      `UPDATE focus_sessions SET state = 'completed' WHERE user_id = $1 AND id = $2`,
      [req.user.id, session_id]
    );

    // Update task status
    await client.query(
      `UPDATE tasks SET status = 'completed', updated_at = NOW(), version = version + 1
       WHERE user_id = $1 AND id = $2`,
      [req.user.id, session.task_id]
    );

    // Record history event
    await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'completed', $3, $4)`,
      [req.user.id, session.task_id, JSON.stringify({ state: session.state }), JSON.stringify({ state: 'completed' })]
    );

    await client.query('COMMIT');
    res.json({ success: true, task_title: session.task_title });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Create checkpoint (resume note)
router.post('/checkpoint', requireAuth, async (req, res) => {
  const parsed = createCheckpointSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { task_id, note } = parsed.data;

  // Verify task ownership
  const taskRes = await query(
    'SELECT 1 FROM tasks WHERE user_id = $1 AND id = $2',
    [req.user.id, task_id]
  );
  if (taskRes.rows.length === 0) {
    return res.status(404).json({ error: 'Task not found' });
  }

  const result = await query(
    `INSERT INTO task_checkpoints (user_id, task_id, note)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [req.user.id, task_id, note]
  );

  // Also record as task event
  await query(
    `INSERT INTO task_events (user_id, task_id, event_type, new_state)
     VALUES ($1, $2, 'checkpoint', $3)`,
    [req.user.id, task_id, JSON.stringify({ note })]
  );

  res.status(201).json({ checkpoint: result.rows[0] });
});

// Get checkpoints for a task
router.get('/checkpoints/:taskId', requireAuth, async (req, res) => {
  const { taskId } = req.params;
  const result = await query(
    `SELECT * FROM task_checkpoints
     WHERE user_id = $1 AND task_id = $2
     ORDER BY created_at DESC`,
    [req.user.id, taskId]
  );
  res.json({ checkpoints: result.rows });
});

module.exports = router;
