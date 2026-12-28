import { describe, expect, it } from 'vitest';
import {
  LEARNING_PRIZE_COUPON_VALID_MS,
  LEARNING_TASKS,
  applyLearningUpdate,
  formatLearningCouponTime,
  generateLearningPrizeCoupon,
  getLearningSummary,
  normalizeNotificationSettings,
} from '../src/shared/learning';

describe('learning checklist & notification settings', () => {
  it('normalizes notification settings with 3 independent switches', () => {
    expect(normalizeNotificationSettings()).toEqual({
      enabled: false,
      agentTaskComplete: true,
      scheduledTaskComplete: true,
      agentNeedsInput: true,
    });
    expect(
      normalizeNotificationSettings({
        enabled: true,
        scheduledTaskComplete: false,
        agentNeedsInput: false,
      }),
    ).toEqual({
      enabled: true,
      agentTaskComplete: true,
      scheduledTaskComplete: false,
      agentNeedsInput: false,
    });
  });

  it('numbers tasks sequentially 1..12 and requires accepting challenge before tracking completions', () => {
    expect(LEARNING_TASKS).toHaveLength(12);
    expect(LEARNING_TASKS.map((task) => task.globalOrder)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(LEARNING_TASKS.filter((task) => task.tier === 'novice').map((task) => task.code)).toEqual([
      'YL-101',
      'YL-102',
      'YL-103',
      'YL-104',
    ]);

    // Before accepting challenge, step actions do not complete tasks
    const preAccept = applyLearningUpdate(
      undefined,
      { type: 'steps', steps: ['notify_enable', 'theme_switch'] },
      500,
    );
    expect(preAccept.learning.accepted).toBe(false);
    expect(preAccept.newlyCompletedCodes).toEqual([]);
    expect(getLearningSummary(preAccept.learning).completedCount).toBe(0);

    // Accept challenge
    let state = applyLearningUpdate(preAccept.learning, { type: 'accept' }, 1000).learning;
    expect(state.accepted).toBe(true);
    expect(state.selectedTaskCode).toBe('YL-101');

    // Complete out-of-order master task #11 (YL-304)
    const r1 = applyLearningUpdate(
      state,
      { type: 'steps', steps: ['feedback_submitted'], passiveSteps: ['about_visited'] },
      2000,
    );
    state = r1.learning;
    expect(r1.newlyCompletedCodes).toEqual(['YL-304']);
    expect(r1.allJustCompleted).toBe(false);
    expect(getLearningSummary(state).completedCount).toBe(1);

    // Retry YL-304 -> clears completion & ignores passiveSteps until fresh steps arrive
    state = applyLearningUpdate(state, { type: 'retry', code: 'YL-304' }, 3000).learning;
    expect(getLearningSummary(state).completedCount).toBe(0);
    expect(state.retryingTasks).toContain('YL-304');

    const r2 = applyLearningUpdate(
      state,
      { type: 'steps', steps: ['feedback_submitted'], passiveSteps: ['about_visited'] },
      4000,
    );
    state = r2.learning;
    expect(r2.newlyCompletedCodes).toEqual([]);

    const r3 = applyLearningUpdate(state, { type: 'steps', steps: ['about_visited'] }, 5000);
    state = r3.learning;
    expect(r3.newlyCompletedCodes).toEqual(['YL-304']);
    expect(state.retryingTasks).not.toContain('YL-304');

    // Complete novice task #4 (YL-104): Codex desktop -> terminal switch + multi-window split
    const rSwitch = applyLearningUpdate(
      state,
      { type: 'steps', steps: ['codex_switch_terminal'] },
      5500,
    );
    state = rSwitch.learning;
    expect(rSwitch.newlyCompletedCodes).toEqual([]);
    expect(state.completedSteps?.codex_switch_terminal).toBe(5500);

    const rSplit = applyLearningUpdate(
      state,
      { type: 'steps', steps: ['workspace_multi_window'] },
      5600,
    );
    state = rSplit.learning;
    expect(rSplit.newlyCompletedCodes).toEqual(['YL-104']);
    expect(getLearningSummary(state).completedCount).toBe(2);

    // Complete all remaining tasks -> unlocks mystery grand prize & generates immutable 16-char coupon
    const allSteps = LEARNING_TASKS.flatMap((task) => task.steps.map((step) => step.id));
    const completionTs = new Date(2026, 11, 28, 13, 6, 42).getTime();
    const rAll = applyLearningUpdate(state, { type: 'steps', steps: allSteps }, completionTs);
    expect(rAll.allJustCompleted).toBe(true);
    expect(getLearningSummary(rAll.learning)).toMatchObject({
      totalCount: 12,
      completedCount: 12,
      percent: 100,
      allCompleted: true,
    });

    const firstCoupon = rAll.learning.prizeCoupon;
    expect(firstCoupon).toBeDefined();
    expect(firstCoupon!.code).toMatch(/^YS2612281306[A-Z2-9]{4}$/);
    expect(firstCoupon!.code).toHaveLength(16);
    expect(firstCoupon!.issuedAt).toBe(completionTs);
    expect(firstCoupon!.expiresAt).toBe(completionTs + LEARNING_PRIZE_COUPON_VALID_MS);

    // Viewing prize, retrying a task, and re-completing must NEVER change the already-generated coupon
    const afterView = applyLearningUpdate(
      rAll.learning,
      { type: 'viewPrize' },
      completionTs + 60_000,
    );
    expect(afterView.learning.prizeViewed).toBe(true);
    expect(afterView.learning.prizeCoupon).toEqual(firstCoupon);

    const afterRetry = applyLearningUpdate(
      afterView.learning,
      { type: 'retry', code: 'YL-304' },
      completionTs + 120_000,
    );
    expect(afterRetry.learning.prizeCoupon).toEqual(firstCoupon);

    const afterRecomplete = applyLearningUpdate(
      afterRetry.learning,
      { type: 'steps', steps: ['about_visited', 'feedback_submitted'] },
      completionTs + 180_000,
    );
    expect(afterRecomplete.allJustCompleted).toBe(true);
    expect(afterRecomplete.learning.prizeCoupon).toEqual(firstCoupon);
  });

  it('generates minute-precision 16-char coupon and backfills legacy completed records on viewPrize', () => {
    const ts = new Date(2026, 3, 5, 9, 4, 30).getTime();
    const coupon = generateLearningPrizeCoupon(ts, () => 0);
    expect(coupon.code).toBe('YS2604050904AAAA');
    expect(coupon.code).toHaveLength(16);
    expect(coupon.issuedAt).toBe(ts);
    expect(coupon.expiresAt).toBe(ts + LEARNING_PRIZE_COUPON_VALID_MS);
    expect(formatLearningCouponTime(coupon.issuedAt)).toBe('2026-04-05 09:04');
    expect(formatLearningCouponTime(coupon.expiresAt)).toBe('2026-04-12 09:04');

    // Legacy record: all 12 tasks completed before prizeCoupon field existed
    const legacyCompletedTasks: Record<string, number> = {};
    const legacyCompletedSteps: Record<string, number> = {};
    for (const task of LEARNING_TASKS) {
      legacyCompletedTasks[task.code] = ts - 10_000;
      for (const step of task.steps) {
        legacyCompletedSteps[step.id] = ts - 10_000;
      }
    }
    const backfilled = applyLearningUpdate(
      {
        accepted: true,
        completedTasks: legacyCompletedTasks,
        completedSteps: legacyCompletedSteps,
      },
      { type: 'viewPrize' },
      ts,
    );
    expect(backfilled.learning.prizeCoupon).toBeDefined();
    expect(backfilled.learning.prizeCoupon!.code).toMatch(/^YS2604050904[A-Z2-9]{4}$/);
    expect(backfilled.learning.prizeCoupon!.code).toHaveLength(16);

    // Subsequent viewPrize preserves the backfilled coupon
    const secondView = applyLearningUpdate(
      backfilled.learning,
      { type: 'viewPrize' },
      ts + 3_600_000,
    );
    expect(secondView.learning.prizeCoupon).toEqual(backfilled.learning.prizeCoupon);
  });
});