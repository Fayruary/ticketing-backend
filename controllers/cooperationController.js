const crypto = require("crypto");
const pool = require("../config/db");
const { snap, coreApi, clientKey } = require("../config/midtrans");

const isUUID = (str) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(str || ""));

let schemaEnsured = false;

const ensureEventCooperationSchema = async (db = pool) => {
  if (schemaEnsured) return;
  await db.query(`
    ALTER TABLE events
      ADD COLUMN IF NOT EXISTS genre VARCHAR(100),
      ADD COLUMN IF NOT EXISTS cooperation_package_id INTEGER,
      ADD COLUMN IF NOT EXISTS cooperation_package_name VARCHAR(255),
      ADD COLUMN IF NOT EXISTS cooperation_duration VARCHAR(100),
      ADD COLUMN IF NOT EXISTS cooperation_price NUMERIC,
      ADD COLUMN IF NOT EXISTS cooperation_invoice_code VARCHAR(100),
      ADD COLUMN IF NOT EXISTS cooperation_payment_status VARCHAR(50),
      ADD COLUMN IF NOT EXISTS cooperation_snap_token TEXT,
      ADD COLUMN IF NOT EXISTS cooperation_midtrans_id VARCHAR(255),
      ADD COLUMN IF NOT EXISTS cooperation_paid_at TIMESTAMP
  `);
  schemaEnsured = true;
};

const toIntOrNull = (v) => {
  if (v === "" || v === undefined || v === null) return null;
  const n = Number(String(v).replace(/\./g, ""));
  return Number.isInteger(n) ? n : NaN;
};

const generateCoopInvoice = () => {
  const random = Math.floor(100000 + Math.random() * 900000);
  return `COOP-${Date.now()}-${random}`;
};

// ==========================================
// 1. SUBMIT EVENT KERJA SAMA + KATEGORI TIKET + MIDTRANS SNAP
// ==========================================
const submitCooperation = async (req, res) => {
  const client = await pool.connect();

  try {
    const {
      // Organizer / Pengaju
      organizer_name,
      company_name,
      organizer_email,
      organizer_phone,
      organizer_address,

      // Paket Kerja Sama
      package_id,
      package_name,
      package_duration,
      package_price,

      // Detail Event (sama seperti Admin Tambah Event)
      name,
      description,
      poster,
      city,
      venue,
      capacity,
      event_date,
      event_time,
      genre,

      // Kategori Tiket & Stok
      ticket_categories = [],
    } = req.body;

    // Validasi Organizer
    if (!organizer_name?.trim() || !organizer_email?.trim() || !organizer_phone?.trim()) {
      return res.status(400).json({
        success: false,
        message: "Data penyelenggara (Nama PIC, Email, dan No. WhatsApp) wajib diisi",
      });
    }

    // Validasi Event
    if (!name?.trim() || !city?.trim() || !venue?.trim() || !event_date) {
      return res.status(400).json({
        success: false,
        message: "Detail event (Nama Event, Kota, Venue, dan Tanggal) wajib diisi",
      });
    }

    const capacityInt = toIntOrNull(capacity);
    if (Number.isNaN(capacityInt) || (capacityInt !== null && capacityInt < 0)) {
      return res.status(400).json({
        success: false,
        message: "Kapasitas harus berupa angka bulat positif",
      });
    }

    // Validasi Kategori Tiket
    if (!Array.isArray(ticket_categories) || ticket_categories.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Tambahkan minimal 1 kategori tiket beserta harga dan stoknya",
      });
    }

    const cleanedCategories = [];
    for (let i = 0; i < ticket_categories.length; i++) {
      const tc = ticket_categories[i];
      const catName = String(tc?.name || "").trim();
      const catPrice = Number(tc?.price);
      const catStock = parseInt(tc?.stock, 10);

      if (!catName) {
        return res.status(400).json({
          success: false,
          message: `Nama kategori tiket ke-${i + 1} wajib diisi`,
        });
      }
      if (Number.isNaN(catPrice) || catPrice < 0) {
        return res.status(400).json({
          success: false,
          message: `Harga kategori "${catName}" tidak valid`,
        });
      }
      if (Number.isNaN(catStock) || catStock < 0) {
        return res.status(400).json({
          success: false,
          message: `Stok kategori "${catName}" tidak valid`,
        });
      }
      cleanedCategories.push({
        name: catName,
        price: Math.round(catPrice),
        stock: catStock,
      });
    }

    await ensureEventCooperationSchema(client);

    // Ambil detail paket dari DB jika tersedia
    let resolvedPkgId = toIntOrNull(package_id);
    if (Number.isNaN(resolvedPkgId)) resolvedPkgId = null;

    let resolvedPkgName = String(package_name || "").trim();
    let resolvedPkgDuration = String(package_duration || "").trim();
    let resolvedPkgPrice = Number(package_price);

    if (resolvedPkgId !== null) {
      const pkgRes = await client.query(
        `SELECT * FROM cooperation_packages WHERE id = $1`,
        [resolvedPkgId]
      );
      if (pkgRes.rows.length > 0) {
        const dbPkg = pkgRes.rows[0];
        resolvedPkgName = dbPkg.name;
        resolvedPkgDuration = dbPkg.duration;
        resolvedPkgPrice = Number(dbPkg.price);
      }
    }

    if (!resolvedPkgName || Number.isNaN(resolvedPkgPrice) || resolvedPkgPrice <= 0) {
      return res.status(400).json({
        success: false,
        message: "Pilih paket durasi kerja sama yang valid",
      });
    }

    await client.query("BEGIN");

    // 1. Simpan Organizer
    const orgRes = await client.query(
      `INSERT INTO organizers (name, company_name, email, phone, address)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [
        organizer_name.trim(),
        company_name?.trim() || organizer_name.trim(),
        organizer_email.trim(),
        organizer_phone.trim(),
        organizer_address?.trim() || city.trim(),
      ]
    );
    const organizer = orgRes.rows[0];

    // 2. Simpan Event dengan status 'draft' agar ditinjau & dipublikasikan oleh Admin
    const invoiceCode = generateCoopInvoice();
    const eventRes = await client.query(
      `INSERT INTO events
       (organizer_id, name, description, poster, city, venue, capacity, event_date, event_time, genre, status,
        cooperation_package_id, cooperation_package_name, cooperation_duration, cooperation_price,
        cooperation_invoice_code, cooperation_payment_status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12,$13,$14,$15,'pending')
       RETURNING *`,
      [
        organizer.id,
        name.trim(),
        description?.trim() || null,
        poster?.trim() || null,
        city.trim(),
        venue.trim(),
        capacityInt,
        event_date,
        event_time || null,
        genre?.trim() || null,
        resolvedPkgId,
        resolvedPkgName,
        resolvedPkgDuration || "1 Event",
        resolvedPkgPrice,
        invoiceCode,
      ]
    );
    const createdEvent = eventRes.rows[0];

    // 3. Simpan Kategori Tiket & Stok
    const insertedCategories = [];
    for (const cat of cleanedCategories) {
      const catRes = await client.query(
        `INSERT INTO ticket_categories (event_id, name, price, stock)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [createdEvent.id, cat.name, cat.price, cat.stock]
      );
      insertedCategories.push(catRes.rows[0]);
    }

    // 4. Buat Transaksi Midtrans Snap untuk biaya paket kerja sama
    let snapToken = null;
    let midtransRedirectUrl = null;

    try {
      const snapParameter = {
        transaction_details: {
          order_id: invoiceCode,
          gross_amount: Math.round(resolvedPkgPrice),
        },
        customer_details: {
          first_name: organizer_name.trim(),
          email: organizer_email.trim(),
          phone: organizer_phone.trim(),
        },
        item_details: [
          {
            id: `PKG-${resolvedPkgId || "COOP"}`,
            price: Math.round(resolvedPkgPrice),
            quantity: 1,
            name: `${resolvedPkgName} (${resolvedPkgDuration})`.slice(0, 50),
          },
        ],
      };

      const snapResponse = await snap.createTransaction(snapParameter);
      snapToken = snapResponse.token;
      midtransRedirectUrl = snapResponse.redirect_url;
    } catch (midtransErr) {
      console.warn("Midtrans Cooperation API Warning:", midtransErr.message);
      snapToken = `DEMO-SNAP-COOP-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    }

    const finalEventRes = await client.query(
      `UPDATE events SET cooperation_snap_token = $1 WHERE id = $2 RETURNING *`,
      [snapToken, createdEvent.id]
    );

    await client.query("COMMIT");

    res.status(201).json({
      success: true,
      message: "Pengajuan event kerja sama berhasil dikirim! Silakan lanjutkan pembayaran paket via Midtrans.",
      data: {
        event: finalEventRes.rows[0],
        organizer,
        ticket_categories: insertedCategories,
        invoice_code: invoiceCode,
        snap_token: snapToken,
        redirect_url: midtransRedirectUrl,
        client_key: clientKey,
      },
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Submit Cooperation Error:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Gagal mengirim pengajuan event kerja sama",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 2. CEK STATUS PEMBAYARAN KERJA SAMA (Sync Midtrans)
// ==========================================
const getCooperationStatus = async (req, res) => {
  try {
    await ensureEventCooperationSchema();
    const { id } = req.params;
    const whereClause = isUUID(id) ? `e.id = $1` : `e.cooperation_invoice_code = $1`;

    const eventRes = await pool.query(
      `SELECT e.*, o.name AS organizer_name, o.company_name, o.email AS organizer_email, o.phone AS organizer_phone
       FROM events e
       LEFT JOIN organizers o ON o.id = e.organizer_id
       WHERE ${whereClause}`,
      [id]
    );

    if (eventRes.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pengajuan kerja sama tidak ditemukan",
      });
    }

    let event = eventRes.rows[0];

    if (event.cooperation_payment_status === "pending" && event.cooperation_invoice_code) {
      try {
        const statusResponse = await coreApi.transaction.status(event.cooperation_invoice_code);
        const txStatus = statusResponse?.transaction_status;
        if (txStatus === "settlement" || txStatus === "capture") {
          const upd = await pool.query(
            `UPDATE events
             SET cooperation_payment_status = 'paid',
                 cooperation_paid_at = NOW(),
                 cooperation_midtrans_id = $1,
                 updated_at = NOW()
             WHERE id = $2
             RETURNING *`,
            [statusResponse.transaction_id || statusResponse.order_id, event.id]
          );
          if (upd.rows[0]) {
            event = { ...event, ...upd.rows[0] };
          }
        }
      } catch {
        // Abaikan jika invoice belum tercatat di Midtrans API (mis. demo token)
      }
    }

    const catRes = await pool.query(
      `SELECT * FROM ticket_categories WHERE event_id = $1 ORDER BY price ASC`,
      [event.id]
    );

    res.json({
      success: true,
      data: {
        event,
        ticket_categories: catRes.rows,
      },
    });
  } catch (error) {
    console.error("Get Cooperation Status Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal memeriksa status pengajuan kerja sama",
    });
  }
};

// ==========================================
// 3. SIMULASI PEMBAYARAN MIDTRANS SANDBOX (Demo UKK)
// ==========================================
const simulateCooperationPayment = async (req, res) => {
  try {
    await ensureEventCooperationSchema();
    const { id } = req.params;
    const whereClause = isUUID(id) ? `id = $1` : `cooperation_invoice_code = $1`;

    const existing = await pool.query(
      `SELECT * FROM events WHERE ${whereClause}`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pengajuan kerja sama tidak ditemukan",
      });
    }

    const evt = existing.rows[0];

    const updated = await pool.query(
      `UPDATE events
       SET cooperation_payment_status = 'paid',
           cooperation_paid_at = COALESCE(cooperation_paid_at, NOW()),
           cooperation_midtrans_id = COALESCE(cooperation_midtrans_id, $1),
           updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [`SIM-COOP-${Date.now()}`, evt.id]
    );

    const catRes = await pool.query(
      `SELECT * FROM ticket_categories WHERE event_id = $1 ORDER BY price ASC`,
      [evt.id]
    );

    res.json({
      success: true,
      message:
        "Pembayaran kerja sama berhasil diverifikasi! Event Anda masuk ke daftar Admin untuk ditinjau dan dipublikasikan.",
      data: {
        event: updated.rows[0],
        ticket_categories: catRes.rows,
      },
    });
  } catch (error) {
    console.error("Simulate Cooperation Payment Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal memproses simulasi pembayaran kerja sama",
    });
  }
};

module.exports = {
  ensureEventCooperationSchema,
  submitCooperation,
  getCooperationStatus,
  simulateCooperationPayment,
};
