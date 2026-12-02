import { describe, expect, it } from 'vitest';
import { parseTravelText } from '../src/travel-parse.js';

const today = '2027-01-10';

describe('flight tickets (US-05.01)', () => {
  it('reads an e-ticket: carrier, number, route, PNR and IST times', () => {
    const [l, ...rest] = parseTravelText(
      `IndiGo e-ticket
       Booking Reference (PNR): QX7K2M
       Sat, 20 Feb 2027
       6E 2145   DEL  →  BOM
       Departs 14:35   Arrives 16:50`, { today });
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ mode: 'FLIGHT', carrierCode: '6E', flightNumber: '2145', pnr: 'QX7K2M', originIata: 'DEL', destIata: 'BOM', depAt: '2027-02-20T09:05:00.000Z', arrAt: '2027-02-20T11:20:00.000Z' });
    expect(l!.missing).toEqual([]);
  });

  it('reads city names and 12-hour times, and rolls an overnight arrival to the next day', () => {
    const [l] = parseTravelText(`Air India AI 101\nPNR: ABC123\n20-Feb-2027 11:30 PM Delhi to Chennai 01:45 AM`, { today });
    expect(l).toMatchObject({ carrierCode: 'AI', flightNumber: '101', originIata: 'DEL', destIata: 'MAA', depAt: '2027-02-20T18:00:00.000Z', arrAt: '2027-02-20T20:15:00.000Z' });
    expect(l!.arrAt! > l!.depAt!).toBe(true);
  });

  it('reads a return trip as two legs, each with its own date', () => {
    const legs = parseTravelText(
      `PNR XY12AB
       20 Feb 2027  UK 815  BOM 06:10  DEL 08:20
       22 Feb 2027  UK 816  DEL 19:00  BOM 21:10`, { today });
    expect(legs.map((l) => [l.flightNumber, l.originIata, l.destIata, l.depAt])).toEqual([
      ['815', 'BOM', 'DEL', '2027-02-20T00:40:00.000Z'],
      ['816', 'DEL', 'BOM', '2027-02-22T13:30:00.000Z'],
    ]);
  });

  it('gives a missing year to the next time that date comes round', () => {
    const [l] = parseTravelText(`SG 8169 PNR: ZZ9PLU\n5 Mar DEL 07:00 GOI 09:30`, { today });
    expect(l!.depAt).toBe('2027-03-05T01:30:00.000Z');
  });

  it('says what it could not find instead of guessing', () => {
    const [l] = parseTravelText(`Your flight 6E 2145 on 20 Feb 2027`, { today });
    expect(l).toMatchObject({ mode: 'FLIGHT', flightNumber: '2145' });
    expect(l!.depAt).toBeUndefined();
    expect(l!.missing).toEqual(expect.arrayContaining(['departure airport', 'arrival airport', 'departure time', 'booking reference (PNR)']));
  });

  it('does not take a lower-case word or a date for a PNR or flight', () => {
    expect(parseTravelText('PNR is on the way, see 20 Feb 2027 at 10:00', { today })).toEqual([]);
  });
});

describe('train tickets', () => {
  it('reads an IRCTC ticket', () => {
    const [l] = parseTravelText(`IRCTC e-ticket\nPNR: 4521098765\nTrain No: 12951 Mumbai Rajdhani\nDeparture 20-Feb-2027 16:35\nArrival 21-Feb-2027 08:15`, { today });
    expect(l).toMatchObject({ mode: 'TRAIN', flightNumber: '12951', pnr: '4521098765', depAt: '2027-02-20T11:05:00.000Z', arrAt: '2027-02-21T02:45:00.000Z' });
  });
});

describe('hotel vouchers (US-05.02)', () => {
  it('reads name, confirmation and stay dates', () => {
    const [l, ...rest] = parseTravelText(
      `Booking voucher
       Hotel: The Orchid Pune
       Confirmation No: HB88231
       Check-in: 20 Feb 2027 12:00 PM
       Check-out: 21 Feb 2027 11:00 AM`, { today });
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ mode: 'HOTEL', hotelName: 'The Orchid Pune', confirmationNo: 'HB88231', depAt: '2027-02-20T06:30:00.000Z', arrAt: '2027-02-21T05:30:00.000Z' });
    expect(l!.assumed).toEqual([]);
  });

  it('tells the person when it used a standard check-in time', () => {
    const [l] = parseTravelText(`Hotel: Taj Lands End\nReservation ID: TL-4412\nCheck in 20 Feb 2027\nCheck out 22 Feb 2027`, { today });
    expect(l!.depAt).toBe('2027-02-20T08:30:00.000Z'); // 14:00 IST
    expect(l!.arrAt).toBe('2027-02-22T05:30:00.000Z'); // 11:00 IST
    expect(l!.assumed).toEqual(['check-in time 14:00', 'check-out time 11:00']);
  });

  it('returns nothing for text that is not a booking', () => {
    expect(parseTravelText('Hello, are you free on 20 Feb?', { today })).toEqual([]);
  });
});
