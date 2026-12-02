import { describe, it } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  activityEventSchema,
  checkinSchema,
  freezePlanSchema,
} = require('../src/validation.js');

describe('Actual Validation Schemas', () => {
  it('accepts extension interval events without user_id or device_id', () => {
    const res = activityEventSchema.safeParse({
      event_id: 'evt-1',
      epoch: 1,
      type: 'interval',
      start: '2026-12-02T10:00:00.000Z',
      end: '2026-12-02T10:05:00.000Z',
      state: 'active',
      url: 'https://example.com',
      title: 'Example',
      domain: 'example.com',
    });
    assert.strictEqual(res.success, true);
  });

  it('accepts extension focus_change and idle_change events', () => {
    const focusRes = activityEventSchema.safeParse({
      event_id: 'evt-2',
      epoch: 1,
      type: 'focus_change',
      start: '2026-12-02T10:05:00.000Z',
      focused: true,
    });
    const idleRes = activityEventSchema.safeParse({
      event_id: 'evt-3',
      epoch: 1,
      type: 'idle_change',
      start: '2026-12-02T10:06:00.000Z',
      idle: true,
      idle_duration_ms: 60000,
      url: 'https://example.com',
      domain: 'example.com',
    });
    assert.strictEqual(focusRes.success, true);
    assert.strictEqual(idleRes.success, true);
  });

  it('accepts checkin with nullable unused ratings and rejects empty ratings', () => {
    assert.strictEqual(
      checkinSchema.safeParse({ focus_rating: 4, stress_rating: null }).success,
      true
    );
    assert.strictEqual(
      checkinSchema.safeParse({ focus_rating: null, stress_rating: null }).success,
      false
    );
  });

  it('accepts freezePlanSchema with or without plan_id', () => {
    assert.strictEqual(freezePlanSchema.safeParse({}).success, true);
    assert.strictEqual(
      freezePlanSchema.safeParse({ plan_id: '550e8400-e29b-41d4-a716-446655440000' }).success,
      true
    );
  });
});
