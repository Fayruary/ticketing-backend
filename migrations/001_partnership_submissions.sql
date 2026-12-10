-- ============================================================================
-- Migration: 001_partnership_submissions.sql
-- Purpose  : Sistem Pengajuan Kerja Sama Event Organizer (EO) TixGoo
-- Notes    :
--   - Kompatibel dengan skema PostgreSQL/Supabase aktual:
--       * users.id               : UUID
--       * organizers.id          : UUID
--       * events.id              : UUID
--       * cooperation_packages.id: BIGINT (int8)
--   - Tidak mengubah sistem auth/role ('admin' | 'user' | 'petugas').
--   - Tidak menghapus tabel atau mereset data lama.
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 0. Fungsi Trigger updated_at
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_partnership_submission_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ----------------------------------------------------------------------------
-- 1. Penambahan kolom opsional non-breaking pada organizers
--    Menautkan organizer yang terbuat saat pengajuan disetujui ke akun user.
-- ----------------------------------------------------------------------------
ALTER TABLE public.organizers
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_organizers_user_id
  ON public.organizers(user_id);

-- ----------------------------------------------------------------------------
-- 2. Tabel Baru: partnership_submissions
--    Menyimpan pengajuan event/kerja sama dari user, rancangan kategori tiket,
--    status review Admin (pending | revision_requested | approved | rejected),
--    serta referensi ke organizer dan draft event setelah disetujui.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.partnership_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_code VARCHAR(40) NOT NULL UNIQUE,

  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  package_id BIGINT REFERENCES public.cooperation_packages(id) ON DELETE SET NULL,
  package_name VARCHAR(150) NOT NULL,
  package_duration VARCHAR(100),
  package_price NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (package_price >= 0),

  organizer_id UUID REFERENCES public.organizers(id) ON DELETE SET NULL,
  event_id UUID REFERENCES public.events(id) ON DELETE SET NULL,

  -- Data EO & PIC
  eo_name VARCHAR(150) NOT NULL,
  company_name VARCHAR(200),
  pic_name VARCHAR(150) NOT NULL,
  pic_email VARCHAR(150) NOT NULL,
  pic_phone VARCHAR(40) NOT NULL,

  -- Detail Rencana Event
  event_name VARCHAR(200) NOT NULL,
  event_genre VARCHAR(80),
  event_city VARCHAR(120) NOT NULL,
  event_venue VARCHAR(200) NOT NULL,
  estimated_capacity INTEGER CHECK (estimated_capacity IS NULL OR estimated_capacity >= 0),
  event_date DATE NOT NULL,
  event_time TIME WITHOUT TIME ZONE,
  poster_url TEXT,
  event_description TEXT NOT NULL,

  -- Rancangan kategori tiket [{ name, price, stock, description }]
  ticket_categories_draft JSONB NOT NULL DEFAULT '[]'::jsonb,
  eo_notes TEXT,

  -- Status & Catatan Review Admin
  status VARCHAR(30) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'revision_requested', 'approved', 'rejected')),
  admin_note TEXT,
  revision_count INTEGER NOT NULL DEFAULT 0 CHECK (revision_count >= 0),
  reviewed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,

  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_user_id
  ON public.partnership_submissions(user_id);

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_status
  ON public.partnership_submissions(status);

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_event_id
  ON public.partnership_submissions(event_id);

CREATE INDEX IF NOT EXISTS idx_partnership_submissions_created_at
  ON public.partnership_submissions(created_at DESC);

DROP TRIGGER IF EXISTS trg_partnership_submissions_updated_at ON public.partnership_submissions;
CREATE TRIGGER trg_partnership_submissions_updated_at
  BEFORE UPDATE ON public.partnership_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_partnership_submission_updated_at();

-- ----------------------------------------------------------------------------
-- 3. Tabel Baru: partnership_logs
--    Mencatat riwayat aktivitas & perubahan status (submit, revisi, approve, reject)
--    untuk ditampilkan pada halaman pemantauan user dan detail review Admin.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.partnership_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES public.partnership_submissions(id) ON DELETE CASCADE,
  actor_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  actor_role VARCHAR(20) NOT NULL CHECK (actor_role IN ('user', 'admin')),
  action VARCHAR(30) NOT NULL
    CHECK (action IN ('submitted', 'resubmitted', 'revision_requested', 'approved', 'rejected')),
  from_status VARCHAR(30),
  to_status VARCHAR(30) NOT NULL,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_partnership_logs_submission_created
  ON public.partnership_logs(submission_id, created_at ASC);

COMMIT;
