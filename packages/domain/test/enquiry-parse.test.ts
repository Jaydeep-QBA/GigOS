import { describe, expect, it } from 'vitest';
import { feeInText, parseEnquiry } from '../src/enquiry-parse.js';

const today = '2027-01-10';

describe('fees written the way Indians write them', () => {
  it('reads rupee signs, lakh, k and plain budgets into paise', () => {
    expect(feeInText('Fee ₹1,50,000 all inclusive')).toBe(15_000_000);
    expect(feeInText('we can do Rs. 75k')).toBe(7_500_000);
    expect(feeInText('budget is 1.5 lakh')).toBe(15_000_000);
    expect(feeInText('budget 2L max')).toBe(20_000_000);
    expect(feeInText('paying 85000 for the night')).toBe(8_500_000);
    expect(feeInText('INR 12,500.50')).toBe(1_250_050);
  });
  it('does not take a date, a time or a head-count for a fee', () => {
    expect(feeInText('Show on 14 Feb at 8 pm for 300 guests')).toBeUndefined();
    expect(feeInText('see you at 20:30')).toBeUndefined();
  });
});

describe('booking enquiries (EP-02)', () => {
  it('turns a wedding enquiry into a draft gig', () => {
    const e = parseEnquiry('Hi, wedding sangeet in Jaipur on 14 Feb, 45 mins set, budget 1.5 lakh. Are you available?', { today });
    expect(e).toMatchObject({ looksLikeEnquiry: true, category: 'WEDDING', eventDate: '2027-02-14', cityIata: 'JAI', grossFeePaise: 15_000_000, setMinutes: 45, title: 'Wedding JAI' });
    expect(e.missing).toEqual([]);
  });

  it('picks up a venue and says what is missing', () => {
    const e = parseEnquiry('Corporate annual day at Hotel Leela Palace on 03/03/2027', { today });
    expect(e).toMatchObject({ looksLikeEnquiry: true, category: 'CORPORATE', eventDate: '2027-03-03', venueName: 'Hotel Leela Palace' });
    expect(e.missing).toEqual(['fee']);
  });

  it('ignores dates in the past and chit-chat', () => {
    expect(parseEnquiry('Thanks for the great show on 5 Jan!', { today }).looksLikeEnquiry).toBe(false);
    expect(parseEnquiry('good morning, how are you', { today })).toMatchObject({ looksLikeEnquiry: false, missing: ['date', 'city or venue', 'fee'] });
  });

  it('is not an enquiry without a date even if it mentions money', () => {
    expect(parseEnquiry('budget 1 lakh, any time', { today }).looksLikeEnquiry).toBe(false);
  });
});
