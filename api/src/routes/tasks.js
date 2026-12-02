const express = require('express');
const { query, getClient } = require('../db');
const { createTaskSchema, updateTaskSchema } = require('../validation');
const { hashToken } = require('../security');

const router = express.Router();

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

// Get all tasks for user (with project info)
router.get('/', requireAuth, async (req, res) => {
  const { status, project_id, parent_task_id, q } = req.query;

  let whereClause = 'WHERE t.user_id = $1';
  const params = [req.user.id];
  let paramIdx = 2;

  if (status) {
    whereClause += ` AND t.status = $${paramIdx++}`;
    params.push(status);
  }
  if (project_id) {
    whereClause += ` AND t.project_id = $${paramIdx++}`;
    params.push(project_id);
  }
  if (parent_task_id === 'null') {
    whereClause += ` AND t.parent_task_id IS NULL`;
  } else if (parent_task_id) {
    whereClause += ` AND t.parent_task_id = $${paramIdx++}`;
    params.push(parent_task_id);
  }
  if (typeof q === 'string' && q.trim()) {
    whereClause += ` AND t.title ILIKE $${paramIdx++}`;
    params.push(`%${q.trim().slice(0, 255)}%`);
  }

  const result = await query(
    `SELECT t.*, p.name as project_name
     FROM tasks t
     LEFT JOIN projects p ON p.user_id = t.user_id AND p.id = t.project_id
     ${whereClause}
     ORDER BY t.created_at DESC`,
    params
  );
  res.json({ tasks: result.rows });
});

// Get single task with history
router.get('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const taskRes = await query(
    `SELECT t.*, p.name as project_name
     FROM tasks t
     LEFT JOIN projects p ON p.user_id = t.user_id AND p.id = t.project_id
     WHERE t.user_id = $1 AND t.id = $2`,
    [req.user.id, id]
  );
  if (taskRes.rows.length === 0) {
    return res.status(404).json({ error: 'Task not found' });
  }

  const historyRes = await query(
    `SELECT * FROM task_events
     WHERE user_id = $1 AND task_id = $2
     ORDER BY created_at ASC`,
    [req.user.id, id]
  );

  const checkpointsRes = await query(
    `SELECT * FROM task_checkpoints
     WHERE user_id = $1 AND task_id = $2
     ORDER BY created_at DESC`,
    [req.user.id, id]
  );

  const segmentsRes = await query(
    `SELECT ws.* FROM work_segments ws
     JOIN focus_sessions fs ON fs.user_id = ws.user_id AND fs.id = ws.session_id
     WHERE ws.user_id = $1 AND fs.task_id = $2
     ORDER BY ws.started_at ASC`,
    [req.user.id, id]
  );

  res.json({
    task: taskRes.rows[0],
    history: historyRes.rows,
    checkpoints: checkpointsRes.rows,
    work_segments: segmentsRes.rows,
  });
});

// Create task with history event (in transaction)
router.post('/', requireAuth, async (req, res) => {
  const parsed = createTaskSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { title, project_id, parent_task_id, estimate_minutes, status } = parsed.data;

  // Validate ownership of project
  if (project_id) {
    const proj = await query(
      'SELECT 1 FROM projects WHERE user_id = $1 AND id = $2',
      [req.user.id, project_id]
    );
    if (proj.rows.length === 0) {
      return res.status(400).json({ error: 'Project not found or not owned by user' });
    }
  }

  // Validate ownership of parent task
  if (parent_task_id) {
    const parent = await query(
      'SELECT 1 FROM tasks WHERE user_id = $1 AND id = $2',
      [req.user.id, parent_task_id]
    );
    if (parent.rows.length === 0) {
      return res.status(400).json({ error: 'Parent task not found or not owned by user' });
    }
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    const taskRes = await client.query(
      `INSERT INTO tasks (user_id, project_id, parent_task_id, title, estimate_minutes, status)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [req.user.id, project_id, parent_task_id, title, estimate_minutes, status]
    );
    const task = taskRes.rows[0];

    await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'created', NULL, $3)`,
      [req.user.id, task.id, JSON.stringify({ status, estimate_minutes })]
    );

    await client.query('COMMIT');
    res.status(201).json({ task });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Update task with optimistic concurrency control
router.patch('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  const parsed = updateTaskSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten() });
  }
  const { version, ...updates } = parsed.data;

  // Validate ownership of project
  if (updates.project_id !== undefined) {
    if (updates.project_id) {
      const proj = await query(
        'SELECT 1 FROM projects WHERE user_id = $1 AND id = $2',
        [req.user.id, updates.project_id]
      );
      if (proj.rows.length === 0) {
        return res.status(400).json({ error: 'Project not found or not owned by user' });
      }
    }
  }

  // Validate ownership of parent task
  if (updates.parent_task_id !== undefined) {
    if (updates.parent_task_id) {
      const parent = await query(
        'SELECT 1 FROM tasks WHERE user_id = $1 AND id = $2',
        [req.user.id, updates.parent_task_id]
      );
      if (parent.rows.length === 0) {
        return res.status(400).json({ error: 'Parent task not found or not owned by user' });
      }
      // Prevent circular reference
      if (updates.parent_task_id === id) {
        return res.status(400).json({ error: 'Task cannot be its own parent' });
      }
    }
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');

    // Get current task state for history and version check
    const current = await client.query(
      'SELECT * FROM tasks WHERE user_id = $1 AND id = $2 FOR UPDATE',
      [req.user.id, id]
    );
    if (current.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Task not found' });
    }

    const currentTask = current.rows[0];
    if (currentTask.version !== version) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Task changed. Refresh and retry.' });
    }

    // Build update query dynamically
    const setParts = [];
    const params = [req.user.id, id];
    let paramIdx = 3;

    Object.entries(updates).forEach(([key, value]) => {
      const col = key.replace(/([A-Z])/g, '_$1').toLowerCase();
      setParts.push(`${col} = $${paramIdx++}`);
      params.push(value);
    });

    setParts.push('version = version + 1');
    setParts.push('updated_at = NOW()');

    const updateRes = await client.query(
      `UPDATE tasks SET ${setParts.join(', ')} WHERE user_id = $1 AND id = $2 RETURNING *`,
      params
    );

    const newTask = updateRes.rows[0];

    // Record history event
    await client.query(
      `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
       VALUES ($1, $2, 'edited', $3, $4)`,
      [req.user.id, id, JSON.stringify(currentTask), JSON.stringify(newTask)]
    );

    // If status changed, record specific event
    if (updates.status && updates.status !== currentTask.status) {
      await client.query(
        `INSERT INTO task_events (user_id, task_id, event_type, old_state, new_state)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          req.user.id,
          id,
          updates.status,
          JSON.stringify({ status: currentTask.status }),
          JSON.stringify({ status: updates.status }),
        ]
      );
    }

    await client.query('COMMIT');
    res.json({ task: newTask });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
});

// Delete task
router.delete('/:id', requireAuth, async (req, res) => {
  const { id } = req.params;
  await query('DELETE FROM tasks WHERE user_id = $1 AND id = $2', [req.user.id, id]);
  res.json({ success: true });
});

module.exports = router;
