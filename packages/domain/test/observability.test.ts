import { describe, expect, it } from 'vitest';
import { errorBudget, evaluateAlerts, percentile, type AlertInput } from '../src/index.js';

const calm: AlertInput = { deadLetterDepth: 0, rlsViolations: 0, flowP95Ms: 900, templateQuality: 'GREEN', emailSent: 1000, emailBounced: 5, emailComplaints: 0, requests: 100_000, serverErrors: 20 };

describe('error budget', () => {
  it('allows one failure in a thousand', () => {
    expect(errorBudget(100_000, 20)).toMatchObject({ allowedFailures: 100, sloMet: true, budgetUsedPct: 20 });
    expect(errorBudget(100_000, 100)).toMatchObject({ sloMet: true, budgetUsedPct: 100 });
    expect(errorBudget(100_000, 101).sloMet).toBe(false);
    expect(errorBudget(0, 0)).toMatchObject({ availability: null, sloMet: true });
    expect(errorBudget(500, 1)).toMatchObject({ allowedFailures: 0, sloMet: false, budgetUsedPct: 100 });
  });
});

describe('alerts', () => {
  it('stays quiet when things are healthy', () => {
    expect(evaluateAlerts(calm)).toEqual([]);
  });

  it('pages on dead letters, an RLS violation and a slow Flow endpoint', () => {
    const a = evaluateAlerts({ ...calm, deadLetterDepth: 3, rlsViolations: 1, flowP95Ms: 6200 });
    expect(a.map((x) => x.code)).toEqual(['DLQ_DEPTH', 'RLS_VIOLATION', 'FLOW_SLOW']);
    expect(a.every((x) => x.severity === 'PAGE')).toBe(true);
    expect(evaluateAlerts({ ...calm, flowP95Ms: 5000 })).toEqual([]); // exactly 5 s is still fine
  });

  it('flags the template rating and the email rates only when there is enough volume', () => {
    expect(evaluateAlerts({ ...calm, templateQuality: 'YELLOW' })[0]).toMatchObject({ code: 'TEMPLATE_QUALITY', severity: 'WARN' });
    expect(evaluateAlerts({ ...calm, templateQuality: 'RED' })[0]?.severity).toBe('PAGE');
    expect(evaluateAlerts({ ...calm, emailBounced: 21 }).map((x) => x.code)).toEqual(['EMAIL_BOUNCE']); // 2.1%
    expect(evaluateAlerts({ ...calm, emailBounced: 20 })).toEqual([]);
    expect(evaluateAlerts({ ...calm, emailComplaints: 2 }).map((x) => x.code)).toEqual(['EMAIL_COMPLAINT']); // 0.2%
    expect(evaluateAlerts({ ...calm, emailSent: 10, emailBounced: 5, emailComplaints: 3 })).toEqual([]); // too few to judge
  });

  it('warns when the budget is nearly spent and pages when the target is missed', () => {
    expect(evaluateAlerts({ ...calm, serverErrors: 85 })[0]).toMatchObject({ code: 'SLO_BUDGET', severity: 'WARN' });
    expect(evaluateAlerts({ ...calm, serverErrors: 150 })[0]).toMatchObject({ code: 'SLO_BREACH', severity: 'PAGE' });
  });
});

describe('percentile', () => {
  it('picks the 95th of a list', () => {
    expect(percentile([], 95)).toBeNull();
    expect(percentile([100, 200, 300, 400, 5000], 95)).toBe(5000);
    expect(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 95)).toBe(95);
    expect(percentile([7], 50)).toBe(7);
  });
});
