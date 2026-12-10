-- ============================================================================
-- Migration: 002_partnership_payment_and_banner.sql
-- Purpose  : Pembayaran Paket Kerja Sama Midtrans + Auto-Publish Realtime +
--            Form Banner Iklan Bersyarat (Khusus Paket 3 & 6 Bulan)
-- Notes    :
--   - Kompatibel dengan skema eksisting:
--       * cooperation_packages.id : BIGINT (int8)
--       * banners.id              : BIGINT (int8)
--       * partnership_submissions : UUID
--   - Tidak menghapus atau mereset data lama.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Penambahan hak akses banner pada cooperation_packages
-- ----------------------------------------------------------------------------
ALTER TABLE public.cooperation_packages
  ADD COLUMN IF NOT EXISTS includes_banner BOOLEAN NOT NULL DEFAULT false;

UPDATE public.cooperation_packages
SET includes_banner = true
WHERE (
  LOWER(COALESCE(duration, '')) LIKE '%3 bulan%'
  OR LOWER(COALESCE(duration, '')) LIKE '%6 bulan%'
  OR LOWER(COALESCE(name, '')) LIKE '%3 bulan%'
  OR LOWER(COALESCE(name, '')) LIKE '%6 bulan%'
)
AND includes_banner = false;

-- ----------------------------------------------------------------------------
-- 2. Penambahan kolom banner iklan & pembayaran Midtrans pada partnership_submissions
-- ----------------------------------------------------------------------------
ALTER TABLE public.partnership_submissions
  ADD COLUMN IF NOT EXISTS banner_title VARCHAR(200),
  ADD COLUMN IF NOT EXISTS banner_image TEXT,
  ADD COLUMN IF NOT EXISTS banner_id BIGINT REFERENCES public.banners(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS invoice_code VARCHAR(60),
  ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50),
  ADD COLUMN IF NOT EXISTS snap_token TEXT,
  ADD COLUMN IF NOT EXISTS midtrans_transaction_id VARCHAR(120),
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'partnership_submissions_invoice_code_key'
  ) THEN
    ALTER TABLE public.partnership_submissions
      ADD CONSTRAINT partnership_submissions_invoice_code_key UNIQUE (invoice_code);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'partnership_submissions_payment_status_check'
  ) THEN
    ALTER TABLE public.partnership_submissions
      ADD CONSTRAINT partnership_submissions_payment_status_check
      CHECK (payment_status IN ('not_required', 'unpaid', 'paid', 'failed', 'expired'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_payment_status
  ON public.partnership_submissions(payment_status);

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_banner_id
  ON public.partnership_submissions(banner_id);

-- ----------------------------------------------------------------------------
-- 3. Perbarui CHECK constraint action pada partnership_logs
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  c_name text;
BEGIN
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.partnership_logs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%action%'
  LOOP
    EXECUTE format('ALTER TABLE public.partnership_logs DROP CONSTRAINT %I', c_name);
  END LOOP;

  ALTER TABLE public.partnership_logs
    ADD CONSTRAINT partnership_logs_action_check
    CHECK (
      action IN (
        'submitted',
        'resubmitted',
        'revision_requested',
        'approved',
        'rejected',
        'invoiced',
        'paid',
        'payment_failed'
      )
    );
END $$;

COMMIT;
