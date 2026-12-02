-- When WhatsApp reports a reminder as not delivered, the same reminder goes once by email. Remember that it did.
ALTER TABLE wa_messages ADD COLUMN fallback_status text CHECK (fallback_status IN ('SENT', 'FAILED'));
ALTER TABLE wa_messages ADD COLUMN fallback_at timestamptz;
