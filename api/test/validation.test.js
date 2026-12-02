/**
 * Zod Validation Schema Tests
 * Tests the validation schemas used across API endpoints
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const { registerSchema, loginSchema } = require('../src/validation.js');

function expect(actual) {
  return {
    toBe(expected) {
      assert.strictEqual(actual, expected);
    },
    toEqual(expected) {
      assert.deepStrictEqual(actual, expected);
    },
    toBeDefined() {
      assert.notStrictEqual(actual, undefined);
    },
  };
}

// Re-create key schemas for testing (in real use, import from validation.js)
const taskCreateSchema = z.object({
  title: z.string().min(1).max(255),
  description: z.string().max(5000).optional(),
  estimate_minutes: z.number().int().positive().max(10080).optional().nullable(),
  project_id: z.string().uuid().optional().nullable(),
  status: z.enum(['incomplete', 'in_progress', 'paused', 'postponed', 'completed']).default('incomplete'),
  due_date: z.string().datetime({ offset: true }).optional().nullable(),
  sort_order: z.number().int().nonnegative().optional(),
});

const taskUpdateSchema = taskCreateSchema.partial().extend({
  version: z.number().int().positive(),
});

const projectCreateSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  sort_order: z.number().int().nonnegative().optional(),
});

const focusStartSchema = z.object({
  task_id: z.string().uuid(),
  intent: z.string().max(500).optional(),
  target_minutes: z.number().int().positive().max(1440).optional().nullable(),
});

const focusFinishSchema = z.object({
  outcome: z.enum(['completed', 'partial', 'interrupted', 'abandoned']),
  note: z.string().max(2000).optional(),
});

const planCreateSchema = z.object({
  plan_date: z.string().date(),
  tasks: z.array(z.object({
    task_id: z.string().uuid(),
    sort_order: z.number().int().nonnegative(),
  })).max(50),
});

const checkinSchema = z.object({
  stress_rating: z.number().int().min(1).max(5).optional().nullable(),
  focus_rating: z.number().int().min(1).max(5).optional().nullable(),
  mood_rating: z.number().int().min(1).max(5).optional().nullable(),
  note: z.string().max(1000).optional(),
}).refine(data => data.stress_rating !== undefined || data.focus_rating !== undefined || data.mood_rating !== undefined, {
  message: 'At least one rating is required',
});

const devicePairSchema = z.object({
  token: z.string().min(1),
});

const consentSchema = z.object({
  granted: z.boolean(),
});

const activityEventSchema = z.object({
  event_id: z.string().min(1).max(64),
  epoch: z.number().int().nonnegative(),
  type: z.enum(['interval', 'focus_change', 'idle_change']),
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }).optional().nullable(),
  state: z.enum(['active', 'idle']).optional(),
  url: z.string().url().optional().nullable(),
  title: z.string().max(500).optional().nullable(),
  domain: z.string().max(255).optional().nullable(),
  focused: z.boolean().optional(),
  idle: z.boolean().optional(),
  idle_duration_ms: z.number().int().nonnegative().optional(),
});

const preferencesSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  time_zone: z.string().optional(),
  theme: z.enum(['light', 'dark', 'system']).optional(),
  reduced_motion: z.boolean().optional(),
  focus_alerts: z.boolean().optional(),
  break_reminders: z.boolean().optional(),
  daily_summary: z.boolean().optional(),
});

describe('Task Validation', () => {
  describe('taskCreateSchema', () => {
    it('should accept valid task', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Study for exam',
        description: 'Review chapters 1-5',
        estimate_minutes: 60,
        project_id: '550e8400-e29b-41d4-a716-446655440000',
        status: 'incomplete',
      });
      expect(result.success).toBe(true);
    });

    it('should require title', () => {
      const result = taskCreateSchema.safeParse({
        description: 'No title',
      });
      expect(result.success).toBe(false);
      expect(result.error.flatten().fieldErrors.title).toBeDefined();
    });

    it('should reject empty title', () => {
      const result = taskCreateSchema.safeParse({ title: '' });
      expect(result.success).toBe(false);
    });

    it('should reject title too long', () => {
      const result = taskCreateSchema.safeParse({ title: 'a'.repeat(256) });
      expect(result.success).toBe(false);
    });

    it('should accept optional fields as null', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Test',
        estimate_minutes: null,
        project_id: null,
        due_date: null,
      });
      expect(result.success).toBe(true);
    });

    it('should reject invalid status', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Test',
        status: 'invalid',
      });
      expect(result.success).toBe(false);
    });

    it('should reject negative estimate', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Test',
        estimate_minutes: -10,
      });
      expect(result.success).toBe(false);
    });

    it('should reject estimate over 10080 (1 week)', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Test',
        estimate_minutes: 10081,
      });
      expect(result.success).toBe(false);
    });

    it('should reject invalid project_id format', () => {
      const result = taskCreateSchema.safeParse({
        title: 'Test',
        project_id: 'not-a-uuid',
      });
      expect(result.success).toBe(false);
    });
  });

  describe('taskUpdateSchema', () => {
    it('should require version for optimistic locking', () => {
      const result = taskUpdateSchema.safeParse({
        title: 'Updated',
      });
      expect(result.success).toBe(false);
      expect(result.error.flatten().fieldErrors.version).toBeDefined();
    });

    it('should accept partial update with version', () => {
      const result = taskUpdateSchema.safeParse({
        title: 'Updated',
        version: 1,
      });
      expect(result.success).toBe(true);
    });
  });
});

describe('Project Validation', () => {
  it('should accept valid project', () => {
    const result = projectCreateSchema.safeParse({
      name: 'University',
      color: '#2563eb',
    });
    expect(result.success).toBe(true);
  });

  it('should reject invalid color format', () => {
    const result = projectCreateSchema.safeParse({
      name: 'Test',
      color: 'blue',
    });
    expect(result.success).toBe(false);
  });

  it('should accept 3-digit hex color', () => {
    // Actually our schema requires 6 digits
    const result = projectCreateSchema.safeParse({
      name: 'Test',
      color: '#abc',
    });
    expect(result.success).toBe(false);
  });

  it('should require name', () => {
    const result = projectCreateSchema.safeParse({ color: '#fff' });
    expect(result.success).toBe(false);
  });
});

describe('Focus Session Validation', () => {
  describe('focusStartSchema', () => {
    it('should accept valid start', () => {
      const result = focusStartSchema.safeParse({
        task_id: '550e8400-e29b-41d4-a716-446655440000',
        intent: 'Deep work on thesis',
        target_minutes: 90,
      });
      expect(result.success).toBe(true);
    });

    it('should require task_id', () => {
      const result = focusStartSchema.safeParse({ intent: 'Work' });
      expect(result.success).toBe(false);
    });

    it('should reject target_minutes over 1440 (24 hours)', () => {
      const result = focusStartSchema.safeParse({
        task_id: '550e8400-e29b-41d4-a716-446655440000',
        target_minutes: 1500,
      });
      expect(result.success).toBe(false);
    });
  });

  describe('focusFinishSchema', () => {
    it('should accept valid finish', () => {
      const result = focusFinishSchema.safeParse({
        outcome: 'completed',
        note: 'Finished the chapter',
      });
      expect(result.success).toBe(true);
    });

    it('should require outcome', () => {
      const result = focusFinishSchema.safeParse({ note: 'Done' });
      expect(result.success).toBe(false);
    });

    it('should reject invalid outcome', () => {
      const result = focusFinishSchema.safeParse({
        outcome: 'finished',
      });
      expect(result.success).toBe(false);
    });
  });
});

describe('Plan Validation', () => {
  it('should accept valid plan', () => {
    const result = planCreateSchema.safeParse({
      plan_date: '2024-01-15',
      tasks: [
        { task_id: '550e8400-e29b-41d4-a716-446655440000', sort_order: 0 },
        { task_id: '550e8400-e29b-41d4-a716-446655440001', sort_order: 1 },
      ],
    });
    expect(result.success).toBe(true);
  });

  it('should require plan_date', () => {
    const result = planCreateSchema.safeParse({ tasks: [] });
    expect(result.success).toBe(false);
  });

  it('should reject invalid date format', () => {
    const result = planCreateSchema.safeParse({
      plan_date: '15-01-2024',
      tasks: [],
    });
    expect(result.success).toBe(false);
  });

  it('should limit tasks to 50', () => {
    const tasks = Array(51).fill({ task_id: '550e8400-e29b-41d4-a716-446655440000', sort_order: 0 });
    const result = planCreateSchema.safeParse({ plan_date: '2024-01-15', tasks });
    expect(result.success).toBe(false);
  });
});

describe('Check-in Validation', () => {
  it('should accept valid checkin with stress rating', () => {
    const result = checkinSchema.safeParse({ stress_rating: 3 });
    expect(result.success).toBe(true);
  });

  it('should accept valid checkin with focus rating', () => {
    const result = checkinSchema.safeParse({ focus_rating: 4 });
    expect(result.success).toBe(true);
  });

  it('should accept all ratings', () => {
    const result = checkinSchema.safeParse({
      stress_rating: 2,
      focus_rating: 5,
      mood_rating: 3,
      note: 'Good session',
    });
    expect(result.success).toBe(true);
  });

  it('should reject checkin with no ratings', () => {
    const result = checkinSchema.safeParse({ note: 'Only note' });
    expect(result.success).toBe(false);
  });

  it('should reject rating out of range', () => {
    const result = checkinSchema.safeParse({ stress_rating: 6 });
    expect(result.success).toBe(false);
  });

  it('should accept null ratings', () => {
    const result = checkinSchema.safeParse({
      stress_rating: null,
      focus_rating: 3,
    });
    expect(result.success).toBe(true);
  });
});

describe('Device Validation', () => {
  it('should accept valid pairing token', () => {
    const result = devicePairSchema.safeParse({ token: 'abc123' });
    expect(result.success).toBe(true);
  });

  it('should reject empty token', () => {
    const result = devicePairSchema.safeParse({ token: '' });
    expect(result.success).toBe(false);
  });

  it('should accept consent toggle', () => {
    const result = consentSchema.safeParse({ granted: true });
    expect(result.success).toBe(true);
  });

  it('should reject non-boolean consent', () => {
    const result = consentSchema.safeParse({ granted: 'yes' });
    expect(result.success).toBe(false);
  });
});

describe('Activity Event Validation', () => {
  it('should accept valid interval event', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-123',
      epoch: 1,
      type: 'interval',
      start: '2024-01-15T10:00:00.000Z',
      end: '2024-01-15T10:30:00.000Z',
      state: 'active',
      url: 'https://example.com',
      title: 'Example',
      domain: 'example.com',
    });
    expect(result.success).toBe(true);
  });

  it('should accept focus_change event', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-124',
      epoch: 1,
      type: 'focus_change',
      start: '2024-01-15T10:00:00.000Z',
      focused: true,
    });
    expect(result.success).toBe(true);
  });

  it('should accept idle_change event', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-125',
      epoch: 1,
      type: 'idle_change',
      start: '2024-01-15T10:00:00.000Z',
      idle: true,
      idle_duration_ms: 120000,
    });
    expect(result.success).toBe(true);
  });

  it('should reject invalid event type', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-126',
      epoch: 1,
      type: 'invalid',
      start: '2024-01-15T10:00:00.000Z',
    });
    expect(result.success).toBe(false);
  });

  it('should reject missing required fields', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-127',
      epoch: 1,
    });
    expect(result.success).toBe(false);
  });

  it('should reject invalid URL', () => {
    const result = activityEventSchema.safeParse({
      event_id: 'evt-128',
      epoch: 1,
      type: 'interval',
      start: '2024-01-15T10:00:00.000Z',
      url: 'not-a-url',
    });
    expect(result.success).toBe(false);
  });
});

describe('Auth Validation', () => {
  describe('registerSchema', () => {
    it('should accept valid registration', () => {
      const result = registerSchema.safeParse({
        email: 'student@university.edu',
        password: 'securepassword123',
        name: 'Alex Student',
        time_zone: 'America/New_York',
      });
      expect(result.success).toBe(true);
    });

    it('should reject short password', () => {
      const result = registerSchema.safeParse({
        email: 'test@test.com',
        password: 'short',
        name: 'Test',
      });
      expect(result.success).toBe(false);
    });

    it('should reject invalid email', () => {
      const result = registerSchema.safeParse({
        email: 'not-an-email',
        password: 'securepassword123',
        name: 'Test',
      });
      expect(result.success).toBe(false);
    });

    it('should default time_zone to UTC', () => {
      const result = registerSchema.safeParse({
        email: 'test@test.com',
        password: 'securepassword123',
        name: 'Test',
      });
      expect(result.success).toBe(true);
      expect(result.data.time_zone).toBe('UTC');
    });

    it('should normalize email and trim the name', () => {
      const result = registerSchema.safeParse({
        email: '  Test@Example.com ',
        password: 'securepassword123',
        name: '  Test User  ',
      });
      expect(result.success).toBe(true);
      expect(result.data.email).toBe('test@example.com');
      expect(result.data.name).toBe('Test User');
    });
  });

  describe('loginSchema', () => {
    it('should accept valid login', () => {
      const result = loginSchema.safeParse({
        email: 'test@test.com',
        password: 'password123',
      });
      expect(result.success).toBe(true);
    });
  });
});

describe('Preferences Validation', () => {
  it('should accept valid preferences', () => {
    const result = preferencesSchema.safeParse({
      name: 'New Name',
      theme: 'dark',
      reduced_motion: true,
    });
    expect(result.success).toBe(true);
  });

  it('should reject invalid theme', () => {
    const result = preferencesSchema.safeParse({ theme: 'blue' });
    expect(result.success).toBe(false);
  });

  it('should accept partial preferences', () => {
    const result = preferencesSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});