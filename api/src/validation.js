const { z } = require('zod');

const taskStatusEnum = z.enum(['incomplete', 'in_progress', 'paused', 'postponed', 'completed']);
const focusStateEnum = z.enum(['active', 'paused', 'completed', 'abandoned']);

const uuidSchema = z.string().uuid();

const createTaskSchema = z.object({
  title: z.string().min(1).max(255),
  project_id: uuidSchema.nullable().optional(),
  parent_task_id: uuidSchema.nullable().optional(),
  estimate_minutes: z.number().int().positive().max(1440).default(30),
  status: taskStatusEnum.default('incomplete'),
});

const updateTaskSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  project_id: uuidSchema.nullable().optional(),
  parent_task_id: uuidSchema.nullable().optional(),
  status: taskStatusEnum.optional(),
  estimate_minutes: z.number().int().positive().max(1440).optional(),
  version: z.number().int().positive(),
});

const createProjectSchema = z.object({
  name: z.string().min(1).max(150),
});

const startFocusSchema = z.object({
  task_id: uuidSchema,
  target_duration_minutes: z.number().int().positive().max(1440).default(25),
  request_key: z.string().min(1).max(128),
});

const pauseFocusSchema = z.object({
  session_id: uuidSchema,
  request_key: z.string().min(1).max(128),
});

const resumeFocusSchema = z.object({
  session_id: uuidSchema,
  request_key: z.string().min(1).max(128),
});

const finishFocusSchema = z.object({
  session_id: uuidSchema,
  request_key: z.string().min(1).max(128),
});

const createCheckpointSchema = z.object({
  task_id: uuidSchema,
  note: z.string().min(1).max(5000),
});

const checkinSchema = z.object({
  focus_rating: z.number().int().min(1).max(5).nullable().optional(),
  stress_rating: z.number().int().min(1).max(5).nullable().optional(),
  energy_rating: z.number().int().min(1).max(5).nullable().optional(),
}).refine(
  data => data.focus_rating != null || data.stress_rating != null || data.energy_rating != null,
  { message: 'At least one rating is required' }
);

const createPlanSchema = z.object({
  plan_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const addTaskToPlanSchema = z.object({
  task_id: uuidSchema,
  position: z.number().int().nonnegative().default(0),
});

const freezePlanSchema = z.object({
  plan_id: uuidSchema.optional(),
});

const registerSchema = z.object({
  email: z.string().trim().email().max(255).toLowerCase(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
  time_zone: z.string().min(1).max(64).default('UTC'),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(255).toLowerCase(),
  password: z.string().min(1),
});

const preferencesSchema = z.object({
  quiet_overview: z.boolean().optional(),
  reduced_motion: z.boolean().optional(),
});

const devicePairSchema = z.object({
  token: z.string().min(1),
});

const consentSchema = z.object({
  device_id: uuidSchema,
  granted: z.boolean(),
});

const activityEventSchema = z.object({
  event_id: z.string().min(1).max(128),
  user_id: uuidSchema.optional(),
  device_id: uuidSchema.optional(),
  type: z.enum(['interval', 'transition', 'focus_change', 'idle_change']),
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }).nullable().optional(),
  state: z.enum(['active', 'idle']).optional(),
  url: z.string().max(2048).nullable().optional(),
  title: z.string().max(500).nullable().optional(),
  domain: z.string().max(255).nullable().optional(),
  category: z.string().max(255).optional(),
  previous_domain: z.string().max(255).optional(),
  focused: z.boolean().optional(),
  idle: z.boolean().optional(),
  idle_duration_ms: z.number().int().nonnegative().optional(),
  epoch: z.number().int().nonnegative(),
});

module.exports = {
  createTaskSchema,
  updateTaskSchema,
  createProjectSchema,
  startFocusSchema,
  pauseFocusSchema,
  resumeFocusSchema,
  finishFocusSchema,
  createCheckpointSchema,
  checkinSchema,
  createPlanSchema,
  addTaskToPlanSchema,
  freezePlanSchema,
  registerSchema,
  loginSchema,
  preferencesSchema,
  devicePairSchema,
  consentSchema,
  activityEventSchema,
};
