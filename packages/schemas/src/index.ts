import { z } from 'zod';

/**
 * Shared Zod schemas: enums used across apps, and the strict JSON contract the AI extractor must return
 * (US-02.06). The extractor is never trusted: anything that fails these schemas goes to manual review.
 */

export const Role = z.enum(['ROLE_SOLO', 'ROLE_ADMIN', 'ROLE_CREW', 'ROLE_CA_READONLY']);
export type Role = z.infer<typeof Role>;

export const WorkspaceType = z.enum(['SOLO', 'BAND', 'AGENCY']);
export const GigStatus = z.enum(['INQUIRY', 'FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED', 'COMPLETED', 'CANCELLED']);
export const DealStructure = z.enum(['LANDED', 'PLUS_TRAVEL']);
export const GigCategory = z.enum(['CORPORATE', 'WEDDING', 'FESTIVAL', 'CLUB', 'COLLEGE', 'STUDIO_SESSION', 'TEACHING', 'OTHER']);
export const SourceChannel = z.enum(['WHATSAPP', 'EMAIL', 'PICKER', 'APP', 'MAGIC_LINK']);
export const ExpenseClassification = z.enum(['LANDED_COST', 'INCIDENTAL_TAXABLE', 'PURE_AGENT_RULE33']);

/** DPDP purposes — one toggle each, never pre-ticked (US-01.01). CORE is required to use the app. */
export const ConsentPurpose = z.enum([
  'CORE_ACCOUNT',
  'INGESTION_AI',
  'VOICE_TRANSCRIPTION',
  'GOOGLE_CALENDAR',
  'CLIENT_PAYMENT_REMINDERS',
  'PRODUCT_ANALYTICS',
]);
export type ConsentPurpose = z.infer<typeof ConsentPurpose>;

export const Confidence = z.enum(['HIGH', 'MEDIUM', 'LOW']);

/** Every extracted value carries its own confidence; MEDIUM/LOW dates, fees and PNRs render amber. */
const field = <T extends z.ZodType>(value: T) => z.object({ value: value.nullable(), confidence: Confidence });

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const isoInstant = z.string().datetime({ offset: true });
const paise = z.number().int().nonnegative();
const iata = z.string().regex(/^[A-Z]{3}$/);

export const GigInquiry = z.object({
  type: z.literal('GIG_INQUIRY'),
  title: field(z.string().max(200)),
  eventDate: field(isoDate),
  city: field(z.string().max(100)),
  venueStateCode: field(z.string().regex(/^\d{2}$/)),
  venueName: field(z.string().max(200)),
  grossFee: field(paise),
  dealStructure: field(DealStructure),
  statusIntent: field(z.enum(['INQUIRY', 'FIRST_HOLD', 'SECOND_HOLD', 'CONFIRMED'])),
  soundcheckAt: field(isoInstant),
  setStartAt: field(isoInstant),
  curfewAt: field(isoInstant),
  clientName: field(z.string().max(200)),
});

export const ScheduleUpdate = z.object({
  type: z.literal('SCHEDULE_UPDATE'),
  gigHint: field(z.string().max(200)),
  changes: z
    .array(
      z.object({
        field: z.enum(['LOAD_IN', 'SOUNDCHECK', 'DOORS', 'SET_START', 'SET_DURATION', 'CURFEW', 'VENUE', 'DATE']),
        newValue: z.string().max(200),
        confidence: Confidence,
      }),
    )
    .max(20),
});

export const Cancellation = z.object({
  type: z.literal('CANCELLATION'),
  gigHint: field(z.string().max(200)),
  reason: field(z.string().max(500)),
});

export const FlightTicket = z.object({
  type: z.literal('FLIGHT_TICKET'),
  legs: z
    .array(
      z.object({
        airline: field(z.string().max(60)),
        carrierCode: field(z.string().regex(/^[A-Z0-9]{2}$/)),
        flightNumber: field(z.string().max(10)),
        pnr: field(z.string().regex(/^[A-Z0-9]{5,8}$/)),
        origin: field(iata),
        destination: field(iata),
        departAt: field(isoInstant),
        arriveAt: field(isoInstant),
        passengerNames: z.array(z.string().max(100)).max(20),
        cabinBaggageKg: field(z.number().nonnegative()),
        checkinBaggageKg: field(z.number().nonnegative()),
        seat: field(z.string().max(5)),
        bookedBy: field(z.enum(['PROMOTER_BOOKED', 'ARTIST_OUT_OF_POCKET'])),
      }),
    )
    .min(1)
    .max(10),
});

export const HotelVoucher = z.object({
  type: z.literal('HOTEL_VOUCHER'),
  hotelName: field(z.string().max(200)),
  address: field(z.string().max(500)),
  checkIn: field(isoInstant),
  checkOut: field(isoInstant),
  confirmationNumber: field(z.string().max(40)),
  rooms: field(z.number().int().positive()),
  guestNames: z.array(z.string().max(100)).max(30),
  bookedBy: field(z.enum(['PROMOTER_BOOKED', 'ARTIST_OUT_OF_POCKET'])),
});

export const ExpenseReceipt = z.object({
  type: z.literal('EXPENSE_RECEIPT'),
  merchant: field(z.string().max(200)),
  date: field(isoDate),
  amount: field(paise),
  gstinOnBill: field(z.string().max(15)),
  taxAmount: field(paise),
  category: field(z.enum(['FLIGHT', 'TRAIN', 'HOTEL', 'CAB_TOLL', 'EXCESS_BAGGAGE', 'MEALS', 'BACKLINE', 'OTHER'])),
});

export const PaymentProof = z.object({
  type: z.literal('PAYMENT_PROOF'),
  amount: field(paise),
  utr: field(z.string().max(30)),
  date: field(isoDate),
  payerName: field(z.string().max(200)),
  invoiceNumberHint: field(z.string().max(30)),
});

export const ExtractionEvent = z.discriminatedUnion('type', [
  GigInquiry,
  ScheduleUpdate,
  Cancellation,
  FlightTicket,
  HotelVoucher,
  ExpenseReceipt,
  PaymentProof,
]);
export type ExtractionEvent = z.infer<typeof ExtractionEvent>;

/** The extractor returns one or more events per artifact. */
export const ExtractionResult = z.object({ events: z.array(ExtractionEvent).max(20) });
export type ExtractionResult = z.infer<typeof ExtractionResult>;
