import { describe, expect, it } from 'vitest';
import { ExtractionResult } from '../src/index.js';

describe('AI extraction contract (US-02.06)', () => {
  it('accepts a well-formed gig inquiry from the Pune voice note', () => {
    const parsed = ExtractionResult.safeParse({
      events: [
        {
          type: 'GIG_INQUIRY',
          title: { value: 'Pune Arena Afterparty', confidence: 'HIGH' },
          eventDate: { value: '2026-12-14', confidence: 'HIGH' },
          city: { value: 'Pune', confidence: 'HIGH' },
          venueStateCode: { value: '27', confidence: 'HIGH' },
          venueName: { value: null, confidence: 'LOW' },
          grossFee: { value: 12_500_000, confidence: 'HIGH' },
          dealStructure: { value: 'LANDED', confidence: 'HIGH' },
          statusIntent: { value: 'CONFIRMED', confidence: 'HIGH' },
          soundcheckAt: { value: '2026-12-14T16:30:00+05:30', confidence: 'MEDIUM' },
          setStartAt: { value: null, confidence: 'LOW' },
          curfewAt: { value: '2026-12-14T22:00:00+05:30', confidence: 'MEDIUM' },
          clientName: { value: 'Arena PR', confidence: 'MEDIUM' },
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects rupee floats, unknown event types and injected extra instructions', () => {
    expect(
      ExtractionResult.safeParse({ events: [{ type: 'PAYMENT_PROOF', amount: { value: 1534.5, confidence: 'HIGH' } }] }).success,
    ).toBe(false);
    expect(ExtractionResult.safeParse({ events: [{ type: 'MARK_INVOICE_PAID' }] }).success).toBe(false);
  });
});
