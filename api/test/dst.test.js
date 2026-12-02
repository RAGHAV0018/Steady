/**
 * DST (Daylight Saving Time) Boundary Tests
 * Tests that date/time handling correctly manages DST transitions
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { DateTime } from 'luxon';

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

// Helper function from reports.js
function getDayBounds(userTimeZone, dateStr) {
  const dt = DateTime.fromISO(dateStr, { zone: userTimeZone }).startOf('day');
  const start = dt.toUTC().toISO();
  const end = dt.plus({ days: 1 }).toUTC().toISO();
  return { start, end, localDate: dt.toISODate() };
}

describe('DST Boundary Handling', () => {
  describe('Spring Forward (DST Start)', () => {
    // US Eastern: 2024-03-10 02:00 -> 03:00 (loses 1 hour)
    // UTC-5 becomes UTC-4

    it('should correctly calculate day bounds on DST start day', () => {
      const { start, end, localDate } = getDayBounds('America/New_York', '2024-03-10');

      expect(localDate).toBe('2024-03-10');
      expect(start).toBeDefined();
      expect(end).toBeDefined();

      const startDt = DateTime.fromISO(start);
      const endDt = DateTime.fromISO(end);

      // Day should be 23 hours long (1 hour lost)
      const durationHours = endDt.diff(startDt, 'hours').hours;
      expect(durationHours).toBe(23);
    });

    it('should handle work segments crossing DST start', () => {
      // Segment starts before DST, ends after
      const segmentStart = DateTime.fromISO('2024-03-10T06:00:00.000Z'); // 1:00 AM EST
      const segmentEnd = DateTime.fromISO('2024-03-10T08:00:00.000Z');   // 4:00 AM EDT (was 3:00 EST)

      const durationMinutes = segmentEnd.diff(segmentStart, 'minutes').minutes;
      // Should be 120 minutes (2 hours) even though clock jumped
      expect(durationMinutes).toBe(120);
    });

    it('should calculate correct local times for DST start day', () => {
      const { start, end } = getDayBounds('America/New_York', '2024-03-10');

      const startLocal = DateTime.fromISO(start).setZone('America/New_York');
      const endLocal = DateTime.fromISO(end).setZone('America/New_York');

      expect(startLocal.hour).toBe(0);
      expect(startLocal.minute).toBe(0);
      expect(endLocal.hour).toBe(0);
      expect(endLocal.minute).toBe(0);
      // But endLocal is actually 23 hours later in UTC
    });
  });

  describe('Fall Back (DST End)', () => {
    // US Eastern: 2024-11-03 02:00 -> 01:00 (gains 1 hour)
    // UTC-4 becomes UTC-5

    it('should correctly calculate day bounds on DST end day', () => {
      const { start, end, localDate } = getDayBounds('America/New_York', '2024-11-03');

      expect(localDate).toBe('2024-11-03');

      const startDt = DateTime.fromISO(start);
      const endDt = DateTime.fromISO(end);

      // Day should be 25 hours long (1 hour gained)
      const durationHours = endDt.diff(startDt, 'hours').hours;
      expect(durationHours).toBe(25);
    });

    it('should handle work segments crossing DST end', () => {
      // Segment spans the repeated hour
      const segmentStart = DateTime.fromISO('2024-11-03T05:00:00.000Z'); // 1:00 AM EDT (first)
      const segmentEnd = DateTime.fromISO('2024-11-03T07:00:00.000Z');   // 1:00 AM EST (second) + 1 hour

      const durationMinutes = segmentEnd.diff(segmentStart, 'minutes').minutes;
      // Should be 120 minutes (2 hours)
      expect(durationMinutes).toBe(120);
    });

    it('should handle ambiguous local times correctly', () => {
      // 1:30 AM happens twice on this day - use explicit offsets
      // First 1:30 AM is EDT (UTC-4), second is EST (UTC-5)
      const first = DateTime.fromISO('2024-11-03T01:30:00-04:00'); // First occurrence (EDT)
      const second = DateTime.fromISO('2024-11-03T01:30:00-05:00'); // Second occurrence (EST)

      const diffMinutes = second.diff(first, 'minutes').minutes;
      expect(diffMinutes).toBe(60); // 1 hour apart
    });
  });

  describe('Time Zone Edge Cases', () => {
    it('should handle UTC correctly (no DST)', () => {
      const { start, end } = getDayBounds('UTC', '2024-03-10');

      const durationHours = DateTime.fromISO(end).diff(DateTime.fromISO(start), 'hours').hours;
      expect(durationHours).toBe(24);
    });

    it('should handle southern hemisphere DST (opposite)', () => {
      // Australia/Sydney: DST starts first Sunday in October, ends first Sunday in April
      // 2024-04-07: DST ends (fall back)
      const { start, end } = getDayBounds('Australia/Sydney', '2024-04-07');

      const durationHours = DateTime.fromISO(end).diff(DateTime.fromISO(start), 'hours').hours;
      expect(durationHours).toBe(25); // Gains an hour
    });

    it('should handle time zones without DST', () => {
      // Asia/Tokyo - no DST
      const { start, end } = getDayBounds('Asia/Tokyo', '2024-03-10');

      const durationHours = DateTime.fromISO(end).diff(DateTime.fromISO(start), 'hours').hours;
      expect(durationHours).toBe(24);
    });

    it('should handle half-hour offset zones', () => {
      // Asia/Kolkata - UTC+5:30, no DST
      const { start, end } = getDayBounds('Asia/Kolkata', '2024-03-10');

      const durationHours = DateTime.fromISO(end).diff(DateTime.fromISO(start), 'hours').hours;
      expect(durationHours).toBe(24);
    });

    it('should handle quarter-hour offset zones', () => {
      // Asia/Kathmandu - UTC+5:45, no DST
      const { start, end } = getDayBounds('Asia/Kathmandu', '2024-03-10');

      const durationHours = DateTime.fromISO(end).diff(DateTime.fromISO(start), 'hours').hours;
      expect(durationHours).toBe(24);
    });
  });

  describe('Weekly Report Boundaries', () => {
    it('should handle week spanning DST start', () => {
      // Week starting 2024-03-04 (Monday) spans DST start on 2024-03-10
      const weekStart = DateTime.fromISO('2024-03-04', { zone: 'America/New_York' }).startOf('week');
      const weekEnd = weekStart.plus({ weeks: 1 });

      const durationDays = weekEnd.diff(weekStart, 'days').days;
      expect(durationDays).toBe(7);

      // But in UTC hours...
      const utcHours = weekEnd.toUTC().diff(weekStart.toUTC(), 'hours').hours;
      // 7 days * 24 hours - 1 hour lost = 167 hours
      expect(utcHours).toBe(167);
    });

    it('should handle week spanning DST end', () => {
      // Week starting 2024-10-28 spans DST end on 2024-11-03
      const weekStart = DateTime.fromISO('2024-10-28', { zone: 'America/New_York' }).startOf('week');
      const weekEnd = weekStart.plus({ weeks: 1 });

      const utcHours = weekEnd.toUTC().diff(weekStart.toUTC(), 'hours').hours;
      // 7 days * 24 hours + 1 hour gained = 169 hours
      expect(utcHours).toBe(169);
    });
  });

  describe('Interval Union with DST', () => {
    function mergeIntervals(intervals) {
      if (!intervals.length) return [];
      const sorted = [...intervals].sort((a, b) => a.start - b.start);
      const merged = [];
      for (const interval of sorted) {
        if (merged.length === 0 || interval.start > merged[merged.length - 1].end) {
          merged.push({ ...interval });
        } else {
          merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, interval.end);
        }
      }
      return merged;
    }

    it('should correctly merge intervals across DST start', () => {
      // Two segments that are adjacent across DST boundary
      const intervals = [
        { start: DateTime.fromISO('2024-03-10T06:00:00.000Z').valueOf(), end: DateTime.fromISO('2024-03-10T07:00:00.000Z').valueOf() },
        { start: DateTime.fromISO('2024-03-10T07:00:00.000Z').valueOf(), end: DateTime.fromISO('2024-03-10T08:00:00.000Z').valueOf() },
      ];

      const merged = mergeIntervals(intervals);
      expect(merged.length).toBe(1);
      expect(merged[0].end - merged[0].start).toBe(7200000); // 2 hours in ms
    });

    it('should correctly merge intervals across DST end', () => {
      // Segments during the repeated hour
      const intervals = [
        { start: DateTime.fromISO('2024-11-03T05:00:00.000Z').valueOf(), end: DateTime.fromISO('2024-11-03T06:00:00.000Z').valueOf() },
        { start: DateTime.fromISO('2024-11-03T06:00:00.000Z').valueOf(), end: DateTime.fromISO('2024-11-03T07:00:00.000Z').valueOf() },
      ];

      const merged = mergeIntervals(intervals);
      expect(merged.length).toBe(1);
      expect(merged[0].end - merged[0].start).toBe(7200000); // 2 hours in ms
    });

    it('should not double-count overlapping intervals during DST transition', () => {
      // Browser activity and focus session overlapping during DST transition
      const intervals = [
        { start: DateTime.fromISO('2024-03-10T06:00:00.000Z').valueOf(), end: DateTime.fromISO('2024-03-10T08:00:00.000Z').valueOf() }, // Focus: 2 hours
        { start: DateTime.fromISO('2024-03-10T06:30:00.000Z').valueOf(), end: DateTime.fromISO('2024-03-10T07:30:00.000Z').valueOf() }, // Browser: 1 hour overlapping
      ];

      const merged = mergeIntervals(intervals);
      expect(merged.length).toBe(1);
      // Total unique time should be 2 hours (not 3)
      expect(merged[0].end - merged[0].start).toBe(7200000);
    });
  });

  describe('Date Parsing Consistency', () => {
    it('should parse ISO dates consistently across DST boundaries', () => {
      const dates = [
        '2024-03-09', // Before DST
        '2024-03-10', // DST start
        '2024-03-11', // After DST
        '2024-11-02', // Before DST end
        '2024-11-03', // DST end
        '2024-11-04', // After DST end
      ];

      for (const date of dates) {
        const dt = DateTime.fromISO(date, { zone: 'America/New_York' });
        expect(dt.isValid).toBe(true);
        expect(dt.toISODate()).toBe(date);
      }
    });

    it('should handle startOf day consistently', () => {
      const before = DateTime.fromISO('2024-03-09', { zone: 'America/New_York' }).startOf('day');
      const dstDay = DateTime.fromISO('2024-03-10', { zone: 'America/New_York' }).startOf('day');
      const after = DateTime.fromISO('2024-03-11', { zone: 'America/New_York' }).startOf('day');

      expect(before.hour).toBe(0);
      expect(dstDay.hour).toBe(0);
      expect(after.hour).toBe(0);
    });
  });
});