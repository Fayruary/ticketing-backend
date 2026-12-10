const crypto = require("crypto");
const pool = require("../config/db");
const { snap, coreApi, clientKey } = require("../config/midtrans");

const isUUID = (str) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(str || "").trim()
  );

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FALLBACK_PACKAGES = {
  1: { name: "Paket Per Event", duration: "1 Event", price: 1500000, includes_banner: false },
  2: { name: "Paket 1 Bulan", duration: "1 Bulan Unlimited", price: 3500000, includes_banner: false },
  3: { name: "Paket 3 Bulan", duration: "3 Bulan Unlimited", price: 8500000, includes_banner: true },
  4: { name: "Paket 6 Bulan", duration: "6 Bulan Exclusive", price: 15000000, includes_banner: true },
};

const isBannerEligibleText = (name, duration) =>
  /3\s*bulan|6\s*bulan/i.test(`${name || ""} ${duration || ""}`);

const generateSubmissionCode = () => {
  const year = new Date().getFullYear();
  const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `KJS-${year}-${suffix}`;
};

const generatePartnershipInvoiceCode = () => {
  const random = Math.floor(100000 + Math.random() * 900000);
  return `PTR-INV-${Date.now()}-${random}`;
};

const normalizeTicketCategoriesDraft = (rawList) => {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return {
      valid: false,
      message: "Minimal 1 rancangan kategori tiket wajib diisi",
    };
  }

  if (rawList.length > 20) {
    return {
      valid: false,
      message: "Maksimal 20 kategori tiket dalam satu pengajuan",
    };
  }

  const normalized = [];
  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] || {};
    const name = String(item.name || "").trim();
    const price = Number(item.price);
    const stock = parseInt(item.stock, 10);
    const description = item.description ? String(item.description).trim() : "";

    if (!name) {
      return {
        valid: false,
        message: `Nama kategori tiket #${i + 1} wajib diisi`,
      };
    }
    if (!Number.isFinite(price) || price < 0) {
      return {
        valid: false,
        message: `Harga kategori tiket "${name}" tidak valid`,
      };
    }
    if (!Number.isInteger(stock) || stock <= 0) {
      return {
        valid: false,
        message: `Kuota/stok kategori tiket "${name}" minimal 1 tiket`,
      };
    }

    normalized.push({
      name: name.slice(0, 100),
      price: Math.round(price),
      stock,
      description: description.slice(0, 300),
    });
  }

  return { valid: true, normalized };
};

const validateSubmissionPayload = (body) => {
  const eo_name = String(body.eo_name || "").trim();
  const company_name = body.company_name ? String(body.company_name).trim() : null;
  const pic_name = String(body.pic_name || "").trim();
  const pic_email = String(body.pic_email || "").trim().toLowerCase();
  const pic_phone = String(body.pic_phone || "").trim();

  const event_name = String(body.event_name || "").trim();
  const event_genre = body.event_genre ? String(body.event_genre).trim() : null;
  const event_city = String(body.event_city || "").trim();
  const event_venue = String(body.event_venue || "").trim();
  const event_date = String(body.event_date || "").trim();
  const event_time = body.event_time ? String(body.event_time).trim() : null;
  const poster_url = body.poster_url ? String(body.poster_url).trim() : null;
  const event_description = String(body.event_description || "").trim();
  const eo_notes = body.eo_notes ? String(body.eo_notes).trim() : null;

  const banner_title = body.banner_title ? String(body.banner_title).trim() : null;
  const banner_image = body.banner_image ? String(body.banner_image).trim() : null;

  if (!eo_name || !pic_name || !pic_email || !pic_phone) {
    return {
      valid: false,
      message: "Data penyelenggara & PIC (nama EO, nama PIC, email, nomor HP/WA) wajib diisi",
    };
  }

  if (!EMAIL_REGEX.test(pic_email)) {
    return { valid: false, message: "Format email PIC tidak valid" };
  }

  const digitsOnly = pic_phone.replace(/\D/g, "");
  if (digitsOnly.length < 8 || digitsOnly.length > 16) {
    return { valid: false, message: "Nomor HP/WhatsApp PIC tidak valid" };
  }

  if (!event_name || !event_city || !event_venue || !event_date || !event_description) {
    return {
      valid: false,
      message: "Detail event (nama event, kota, venue, tanggal, dan deskripsi) wajib diisi",
    };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(event_date) || Number.isNaN(Date.parse(event_date))) {
    return { valid: false, message: "Format tanggal event tidak valid (YYYY-MM-DD)" };
  }

  if (event_time && !/^\d{2}:\d{2}(:\d{2})?$/.test(event_time)) {
    return { valid: false, message: "Format jam event tidak valid (HH:MM)" };
  }

  let estimated_capacity = null;
  if (
    body.estimated_capacity !== undefined &&
    body.estimated_capacity !== null &&
    String(body.estimated_capacity).trim() !== ""
  ) {
    const cap = Number(String(body.estimated_capacity).replace(/\./g, ""));
    if (!Number.isInteger(cap) || cap <= 0) {
      return { valid: false, message: "Estimasi kapasitas venue harus berupa angka bulat positif" };
    }
    estimated_capacity = cap;
  }

  if (poster_url && !/^(https?:\/\/|\/uploads\/)/i.test(poster_url)) {
    return {
      valid: false,
      message: "URL poster event harus diawali http://, https://, atau hasil upload yang valid",
    };
  }

  if (banner_image && !/^(https?:\/\/|\/uploads\/)/i.test(banner_image)) {
    return {
      valid: false,
      message: "Gambar banner harus berupa URL http(s):// atau hasil upload banner yang valid",
    };
  }

  const catCheck = normalizeTicketCategoriesDraft(body.ticket_categories_draft);
  if (!catCheck.valid) {
    return { valid: false, message: catCheck.message };
  }

  return {
    valid: true,
    data: {
      eo_name,
      company_name,
      pic_name,
      pic_email,
      pic_phone,
      event_name,
      event_genre,
      event_city,
      event_venue,
      estimated_capacity,
      event_date,
      event_time,
      poster_url,
      event_description,
      ticket_categories_draft: catCheck.normalized,
      eo_notes,
      banner_title,
      banner_image,
    },
  };
};

const resolvePackageInfo = async (clientOrPool, packageIdRaw) => {
  const pkgIdNum = parseInt(packageIdRaw, 10);
  if (Number.isNaN(pkgIdNum) || pkgIdNum <= 0) {
    return { valid: false, message: "Paket kerja sama wajib dipilih" };
  }

  const pkgRes = await clientOrPool.query(
    `SELECT id, name, duration, price, COALESCE(includes_banner, false) AS includes_banner
     FROM cooperation_packages
     WHERE id = $1`,
    [pkgIdNum]
  );

  if (pkgRes.rows.length > 0) {
    const p = pkgRes.rows[0];
    return {
      valid: true,
      package_id: Number(p.id),
      package_name: p.name,
      package_duration: p.duration,
      package_price: Number(p.price),
      includes_banner: Boolean(p.includes_banner) || isBannerEligibleText(p.name, p.duration),
    };
  }

  const countRes = await clientOrPool.query(
    `SELECT COUNT(*)::int AS total FROM cooperation_packages`
  );
  if (countRes.rows[0].total === 0 && FALLBACK_PACKAGES[pkgIdNum]) {
    const fb = FALLBACK_PACKAGES[pkgIdNum];
    return {
      valid: true,
      package_id: null,
      package_name: fb.name,
      package_duration: fb.duration,
      package_price: fb.price,
      includes_banner: fb.includes_banner,
    };
  }

  return { valid: false, message: "Paket kerja sama yang dipilih tidak ditemukan" };
};

const validateBannerWithPackage = (pkgInfo, bannerTitle, bannerImage) => {
  const hasAnyBannerField = Boolean(bannerTitle || bannerImage);
  if (!pkgInfo.includes_banner) {
    if (hasAnyBannerField) {
      return {
        valid: false,
        message:
          "Paket yang dipilih tidak memiliki akses iklan banner homepage (khusus Paket 3 Bulan dan 6 Bulan)",
      };
    }
    return { valid: true };
  }

  if (hasAnyBannerField && (!bannerTitle || !bannerImage)) {
    return {
      valid: false,
      message: "Jika mengisi iklan banner homepage, judul dan gambar banner wajib dilengkapi",
    };
  }

  return { valid: true };
};

const createMidtransSnapToken = async ({ invoiceCode, amount, submission, packageName }) => {
  const roundedAmount = Math.max(0, Math.round(Number(amount) || 0));
  if (roundedAmount <= 0) {
    return `DEMO-SNAP-FREE-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  }

  try {
    const snapParameter = {
      transaction_details: {
        order_id: invoiceCode,
        gross_amount: roundedAmount,
      },
      customer_details: {
        first_name: submission.pic_name,
        email: submission.pic_email,
        phone: submission.pic_phone,
      },
      item_details: [
        {
          id: `PKG-${submission.package_id || "CUSTOM"}`,
          price: roundedAmount,
          quantity: 1,
          name: `${packageName || "Paket Kerja Sama TixGoo"}`.slice(0, 50),
        },
      ],
    };

    const snapResponse = await snap.createTransaction(snapParameter);
    return snapResponse.token;
  } catch (midtransErr) {
    console.warn("Midtrans Partnership Snap Warning:", midtransErr.message);
    return `DEMO-SNAP-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  }
};

const settlePartnershipPayment = async (
  client,
  submission,
  { paymentMethod = "midtrans", transactionId = null } = {}
) => {
  if (submission.payment_status === "paid") {
    return { updatedSubmission: submission, alreadyPaid: true };
  }

  // 1. Tandai lunas
  const paidRes = await client.query(
    `
    UPDATE partnership_submissions
    SET
      payment_status = 'paid',
      paid_at = NOW(),
      payment_method = COALESCE($1, payment_method, 'midtrans'),
      midtrans_transaction_id = COALESCE($2, midtrans_transaction_id)
    WHERE id = $3
    RETURNING *
    `,
    [paymentMethod, transactionId, submission.id]
  );
  let updatedSubmission = paidRes.rows[0];

  // 2. Auto-publish event terkait secara realtime
  if (updatedSubmission.event_id) {
    await client.query(
      `
      UPDATE events
      SET status = 'published', updated_at = NOW()
      WHERE id = $1 AND status = 'draft'
      `,
      [updatedSubmission.event_id]
    );
  }

  // 3. Auto-publish banner ke tabel banners bila paket 3/6 bulan & materi banner diisi
  let bannerCreated = false;
  let eligibleForBanner = isBannerEligibleText(
    updatedSubmission.package_name,
    updatedSubmission.package_duration
  );

  if (updatedSubmission.package_id) {
    const pkgRow = await client.query(
      `SELECT COALESCE(includes_banner, false) AS includes_banner FROM cooperation_packages WHERE id = $1`,
      [updatedSubmission.package_id]
    );
    if (pkgRow.rows.length > 0) {
      eligibleForBanner =
        Boolean(pkgRow.rows[0].includes_banner) || eligibleForBanner;
    }
  }

  if (
    eligibleForBanner &&
    updatedSubmission.banner_image &&
    !updatedSubmission.banner_id
  ) {
    const linkUrl = updatedSubmission.event_id
      ? `/events/${updatedSubmission.event_id}`
      : "/events";
    const bannerTitle =
      updatedSubmission.banner_title || updatedSubmission.event_name;

    const bannerRes = await client.query(
      `
      INSERT INTO banners (title, image, is_active, link_url)
      VALUES ($1, $2, true, $3)
      RETURNING id
      `,
      [bannerTitle, updatedSubmission.banner_image, linkUrl]
    );

    const bannerId = bannerRes.rows[0].id;
    const withBannerRes = await client.query(
      `
      UPDATE partnership_submissions
      SET banner_id = $1
      WHERE id = $2
      RETURNING *
      `,
      [bannerId, updatedSubmission.id]
    );
    updatedSubmission = withBannerRes.rows[0];
    bannerCreated = true;
  }

  // 4. Catat log pembayaran & auto-publish
  const paidNote = bannerCreated
    ? `Pembayaran ${updatedSubmission.invoice_code} berhasil diverifikasi. Event otomatis dipublikasikan dan banner iklan homepage telah diaktifkan.`
    : `Pembayaran ${updatedSubmission.invoice_code} berhasil diverifikasi. Event otomatis dipublikasikan di TixGoo.`;

  await client.query(
    `
    INSERT INTO partnership_logs (
      submission_id, actor_id, actor_role, action, from_status, to_status, note
    )
    VALUES ($1, $2, 'user', 'paid', 'approved', 'approved', $3)
    `,
    [updatedSubmission.id, updatedSubmission.user_id, paidNote]
  );

  // 5. Notifikasi ke EO & Admin
  await client.query(
    `INSERT INTO notifications (user_id, title, message) VALUES ($1, $2, $3)`,
    [
      updatedSubmission.user_id,
      `Pembayaran Lunas & Event Tayang: ${updatedSubmission.event_name}`,
      paidNote,
    ]
  );

  await notifyAdmins(
    client,
    `Pembayaran Kerja Sama Lunas (${updatedSubmission.submission_code})`,
    `${updatedSubmission.eo_name} telah melunasi ${updatedSubmission.invoice_code}. Event "${updatedSubmission.event_name}" otomatis dipublikasikan.`
  );

  return { updatedSubmission, alreadyPaid: false, bannerCreated };
};

const attachLogsAndMetrics = async (submissions) => {
  if (!Array.isArray(submissions) || submissions.length === 0) return [];

  const subIds = submissions.map((s) => s.id);
  const eventIds = submissions.map((s) => s.event_id).filter(Boolean);

  const logsRes = await pool.query(
    `
    SELECT l.*, u.name AS actor_name
    FROM partnership_logs l
    LEFT JOIN users u ON u.id = l.actor_id
    WHERE l.submission_id = ANY($1::uuid[])
    ORDER BY l.created_at ASC
    `,
    [subIds]
  );

  const logsBySubmission = new Map();
  for (const row of logsRes.rows) {
    if (!logsBySubmission.has(row.submission_id)) {
      logsBySubmission.set(row.submission_id, []);
    }
    logsBySubmission.get(row.submission_id).push(row);
  }

  const metricsByEvent = new Map();
  if (eventIds.length > 0) {
    const [catAggRes, onlineAggRes, offlineAggRes] = await Promise.all([
      pool.query(
        `
        SELECT
          event_id,
          COUNT(*)::int AS total_categories,
          COALESCE(SUM(stock), 0)::int AS remaining_stock
        FROM ticket_categories
        WHERE event_id = ANY($1::uuid[])
        GROUP BY event_id
        `,
        [eventIds]
      ),
      pool.query(
        `
        SELECT
          o.event_id,
          COALESCE(SUM(od.ticket_quantity), 0)::int AS online_tickets_sold,
          COALESCE(SUM(od.subtotal), 0)::numeric AS online_revenue
        FROM order_details od
        JOIN orders o ON o.id = od.order_id
        WHERE o.event_id = ANY($1::uuid[]) AND o.status = 'paid'
        GROUP BY o.event_id
        `,
        [eventIds]
      ),
      pool.query(
        `
        SELECT
          event_id,
          COALESCE(SUM(quantity), 0)::int AS offline_tickets_sold,
          COALESCE(SUM(total), 0)::numeric AS offline_revenue
        FROM offline_sales
        WHERE event_id = ANY($1::uuid[])
        GROUP BY event_id
        `,
        [eventIds]
      ),
    ]);

    for (const eid of eventIds) {
      metricsByEvent.set(eid, {
        total_categories: 0,
        remaining_stock: 0,
        online_tickets_sold: 0,
        offline_tickets_sold: 0,
        tickets_sold: 0,
        gross_revenue: 0,
      });
    }
    for (const r of catAggRes.rows) {
      const m = metricsByEvent.get(r.event_id);
      if (m) {
        m.total_categories = r.total_categories;
        m.remaining_stock = r.remaining_stock;
      }
    }
    for (const r of onlineAggRes.rows) {
      const m = metricsByEvent.get(r.event_id);
      if (m) {
        m.online_tickets_sold = r.online_tickets_sold;
        m.tickets_sold += r.online_tickets_sold;
        m.gross_revenue += Number(r.online_revenue || 0);
      }
    }
    for (const r of offlineAggRes.rows) {
      const m = metricsByEvent.get(r.event_id);
      if (m) {
        m.offline_tickets_sold = r.offline_tickets_sold;
        m.tickets_sold += r.offline_tickets_sold;
        m.gross_revenue += Number(r.offline_revenue || 0);
      }
    }
  }

  return submissions.map((s) => ({
    ...s,
    includes_banner:
      Boolean(s.package_includes_banner) ||
      isBannerEligibleText(s.package_name, s.package_duration),
    logs: logsBySubmission.get(s.id) || [],
    event_metrics: s.event_id ? metricsByEvent.get(s.event_id) || null : null,
  }));
};

const notifyAdmins = async (client, title, message) => {
  await client.query(
    `
    INSERT INTO notifications (user_id, title, message)
    SELECT id, $1, $2
    FROM users
    WHERE role = 'admin'
    `,
    [title, message]
  );
};

// ==========================================
// 1. UPLOAD POSTER & BANNER PENGAJUAN
// ==========================================
const uploadPoster = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "File poster event tidak ditemukan",
      });
    }

    const posterUrl = `${req.protocol}://${req.get("host")}/uploads/events/${req.file.filename}`;
    res.json({
      success: true,
      message: "Poster event berhasil diunggah",
      data: { url: posterUrl, filename: req.file.filename },
      url: posterUrl,
    });
  } catch (error) {
    console.error("Upload Partnership Poster Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengunggah poster event",
    });
  }
};

const uploadBanner = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "File banner tidak ditemukan",
      });
    }

    const bannerUrl = `/uploads/banners/${req.file.filename}`;
    res.json({
      success: true,
      message: "Gambar banner berhasil diunggah",
      data: { url: bannerUrl, filename: req.file.filename },
      url: bannerUrl,
    });
  } catch (error) {
    console.error("Upload Partnership Banner Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengunggah gambar banner",
    });
  }
};

// ==========================================
// 2. USER: KIRIM PENGAJUAN KERJA SAMA BARU
// ==========================================
const createSubmission = async (req, res) => {
  const client = await pool.connect();
  try {
    const userId = req.user.id;
    const validation = validateSubmissionPayload(req.body);
    if (!validation.valid) {
      return res.status(400).json({ success: false, message: validation.message });
    }

    const pkgInfo = await resolvePackageInfo(client, req.body.package_id);
    if (!pkgInfo.valid) {
      return res.status(400).json({ success: false, message: pkgInfo.message });
    }

    const d = validation.data;
    const bannerCheck = validateBannerWithPackage(
      pkgInfo,
      d.banner_title,
      d.banner_image
    );
    if (!bannerCheck.valid) {
      return res.status(400).json({ success: false, message: bannerCheck.message });
    }

    const submissionCode = generateSubmissionCode();

    await client.query("BEGIN");

    const insertRes = await client.query(
      `
      INSERT INTO partnership_submissions (
        submission_code,
        user_id,
        package_id,
        package_name,
        package_duration,
        package_price,
        eo_name,
        company_name,
        pic_name,
        pic_email,
        pic_phone,
        event_name,
        event_genre,
        event_city,
        event_venue,
        estimated_capacity,
        event_date,
        event_time,
        poster_url,
        event_description,
        ticket_categories_draft,
        eo_notes,
        banner_title,
        banner_image,
        status,
        payment_status
      )
      VALUES (
        $1,$2,$3,$4,$5,$6,
        $7,$8,$9,$10,$11,
        $12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
        'pending', 'not_required'
      )
      RETURNING *
      `,
      [
        submissionCode,
        userId,
        pkgInfo.package_id,
        pkgInfo.package_name,
        pkgInfo.package_duration,
        pkgInfo.package_price,
        d.eo_name,
        d.company_name,
        d.pic_name,
        d.pic_email,
        d.pic_phone,
        d.event_name,
        d.event_genre,
        d.event_city,
        d.event_venue,
        d.estimated_capacity,
        d.event_date,
        d.event_time,
        d.poster_url,
        d.event_description,
        JSON.stringify(d.ticket_categories_draft),
        d.eo_notes,
        d.banner_title,
        d.banner_image,
      ]
    );

    const created = insertRes.rows[0];

    await client.query(
      `
      INSERT INTO partnership_logs (
        submission_id, actor_id, actor_role, action, from_status, to_status, note
      )
      VALUES ($1, $2, $3, 'submitted', NULL, 'pending', $4)
      `,
      [
        created.id,
        userId,
        req.user.role === "admin" ? "admin" : "user",
        d.eo_notes || "Pengajuan kerja sama dikirim dan menunggu pengecekan Admin.",
      ]
    );

    await notifyAdmins(
      client,
      `Pengajuan Kerja Sama Baru (${submissionCode})`,
      `${d.eo_name} mengajukan event "${d.event_name}" dengan paket ${pkgInfo.package_name}.`
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics([
      { ...created, package_includes_banner: pkgInfo.includes_banner },
    ]);
    res.status(201).json({
      success: true,
      message: "Pengajuan kerja sama berhasil dikirim dan sedang menunggu review Admin.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Create Partnership Submission Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengirim pengajuan kerja sama",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 3. USER: PANTAU DAFTAR PENGAJUAN MILIKNYA
// ==========================================
const getMySubmissions = async (req, res) => {
  try {
    const userId = req.user.id;
    const { status } = req.query;

    const params = [userId];
    let statusFilter = "";
    if (status && status !== "all") {
      statusFilter = " AND ps.status = $2";
      params.push(status);
    }

    const result = await pool.query(
      `
      SELECT
        ps.*,
        COALESCE(cp.includes_banner, false) AS package_includes_banner,
        e.status AS event_status,
        e.name AS live_event_name,
        e.poster AS live_event_poster,
        e.event_date AS live_event_date,
        b.is_active AS banner_is_active,
        reviewer.name AS reviewer_name
      FROM partnership_submissions ps
      LEFT JOIN cooperation_packages cp ON cp.id = ps.package_id
      LEFT JOIN events e ON e.id = ps.event_id
      LEFT JOIN banners b ON b.id = ps.banner_id
      LEFT JOIN users reviewer ON reviewer.id = ps.reviewed_by
      WHERE ps.user_id = $1 ${statusFilter}
      ORDER BY ps.created_at DESC
      `,
      params
    );

    const enriched = await attachLogsAndMetrics(result.rows);

    res.json({
      success: true,
      data: enriched,
    });
  } catch (error) {
    console.error("Get My Partnerships Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengambil daftar pengajuan kerja sama",
    });
  }
};

// ==========================================
// 4. ADMIN: LIHAT SEMUA PENGAJUAN EO
// ==========================================
const getAllSubmissions = async (req, res) => {
  try {
    const { status, payment_status, search } = req.query;
    const params = [];
    const clauses = [];

    if (status && status !== "all") {
      params.push(status);
      clauses.push(`ps.status = $${params.length}`);
    }

    if (payment_status && payment_status !== "all") {
      params.push(payment_status);
      clauses.push(`ps.payment_status = $${params.length}`);
    }

    if (search && String(search).trim() !== "") {
      params.push(`%${String(search).trim()}%`);
      const idx = params.length;
      clauses.push(
        `(LOWER(ps.submission_code) LIKE LOWER($${idx}) OR LOWER(COALESCE(ps.invoice_code, '')) LIKE LOWER($${idx}) OR LOWER(ps.eo_name) LIKE LOWER($${idx}) OR LOWER(ps.event_name) LIKE LOWER($${idx}) OR LOWER(ps.pic_name) LIKE LOWER($${idx}) OR LOWER(ps.event_city) LIKE LOWER($${idx}))`
      );
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    const [listRes, countsRes] = await Promise.all([
      pool.query(
        `
        SELECT
          ps.*,
          COALESCE(cp.includes_banner, false) AS package_includes_banner,
          u.name AS account_name,
          u.email AS account_email,
          e.status AS event_status,
          b.is_active AS banner_is_active,
          reviewer.name AS reviewer_name
        FROM partnership_submissions ps
        JOIN users u ON u.id = ps.user_id
        LEFT JOIN cooperation_packages cp ON cp.id = ps.package_id
        LEFT JOIN events e ON e.id = ps.event_id
        LEFT JOIN banners b ON b.id = ps.banner_id
        LEFT JOIN users reviewer ON reviewer.id = ps.reviewed_by
        ${whereSql}
        ORDER BY
          CASE ps.status
            WHEN 'pending' THEN 1
            WHEN 'revision_requested' THEN 2
            WHEN 'approved' THEN 3
            ELSE 4
          END,
          ps.created_at DESC
        `,
        params
      ),
      pool.query(`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
          COUNT(*) FILTER (WHERE status = 'revision_requested')::int AS revision_requested,
          COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
          COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
          COUNT(*) FILTER (WHERE status = 'approved' AND payment_status IN ('unpaid', 'failed', 'expired'))::int AS unpaid_approved,
          COUNT(*) FILTER (WHERE status = 'approved' AND payment_status = 'paid')::int AS paid_approved
        FROM partnership_submissions
      `),
    ]);

    const enriched = await attachLogsAndMetrics(listRes.rows);

    res.json({
      success: true,
      data: {
        submissions: enriched,
        counts: countsRes.rows[0],
      },
    });
  } catch (error) {
    console.error("Get All Partnerships Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengambil daftar pengajuan EO",
    });
  }
};

// ==========================================
// 5. DETAIL SATU PENGAJUAN (OWNER / ADMIN)
// ==========================================
const getSubmissionById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const result = await pool.query(
      `
      SELECT
        ps.*,
        COALESCE(cp.includes_banner, false) AS package_includes_banner,
        u.name AS account_name,
        u.email AS account_email,
        e.status AS event_status,
        b.is_active AS banner_is_active,
        reviewer.name AS reviewer_name
      FROM partnership_submissions ps
      JOIN users u ON u.id = ps.user_id
      LEFT JOIN cooperation_packages cp ON cp.id = ps.package_id
      LEFT JOIN events e ON e.id = ps.event_id
      LEFT JOIN banners b ON b.id = ps.banner_id
      LEFT JOIN users reviewer ON reviewer.id = ps.reviewed_by
      WHERE ps.id = $1
      `,
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Pengajuan kerja sama tidak ditemukan",
      });
    }

    const submission = result.rows[0];
    if (req.user.role !== "admin" && submission.user_id !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "Anda tidak memiliki izin mengakses pengajuan ini",
      });
    }

    const enriched = await attachLogsAndMetrics([submission]);
    let liveCategories = [];
    if (submission.event_id) {
      const catRes = await pool.query(
        `SELECT id, name, price, stock, description FROM ticket_categories WHERE event_id = $1 ORDER BY price ASC`,
        [submission.event_id]
      );
      liveCategories = catRes.rows;
    }

    res.json({
      success: true,
      data: {
        ...enriched[0],
        live_categories: liveCategories,
      },
    });
  } catch (error) {
    console.error("Get Partnership Detail Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengambil detail pengajuan",
    });
  }
};

// ==========================================
// 6. USER: PERBARUI & KIRIM ULANG REVISI
// ==========================================
const resubmitSubmission = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const validation = validateSubmissionPayload(req.body);
    if (!validation.valid) {
      return res.status(400).json({ success: false, message: validation.message });
    }

    await client.query("BEGIN");

    const existingRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (existingRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const existing = existingRes.rows[0];
    if (existing.user_id !== req.user.id) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        success: false,
        message: "Anda tidak berhak mengubah pengajuan milik pengguna lain",
      });
    }

    if (existing.status !== "revision_requested") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pengajuan hanya dapat diedit dan dikirim ulang saat berstatus Perlu Revisi",
      });
    }

    const pkgInfo = await resolvePackageInfo(client, req.body.package_id);
    if (!pkgInfo.valid) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: pkgInfo.message });
    }

    const d = validation.data;
    const bannerCheck = validateBannerWithPackage(
      pkgInfo,
      d.banner_title,
      d.banner_image
    );
    if (!bannerCheck.valid) {
      await client.query("ROLLBACK");
      return res.status(400).json({ success: false, message: bannerCheck.message });
    }

    const updateRes = await client.query(
      `
      UPDATE partnership_submissions
      SET
        package_id = $1,
        package_name = $2,
        package_duration = $3,
        package_price = $4,
        eo_name = $5,
        company_name = $6,
        pic_name = $7,
        pic_email = $8,
        pic_phone = $9,
        event_name = $10,
        event_genre = $11,
        event_city = $12,
        event_venue = $13,
        estimated_capacity = $14,
        event_date = $15,
        event_time = $16,
        poster_url = $17,
        event_description = $18,
        ticket_categories_draft = $19,
        eo_notes = $20,
        banner_title = $21,
        banner_image = $22,
        status = 'pending',
        revision_count = revision_count + 1
      WHERE id = $23
      RETURNING *
      `,
      [
        pkgInfo.package_id,
        pkgInfo.package_name,
        pkgInfo.package_duration,
        pkgInfo.package_price,
        d.eo_name,
        d.company_name,
        d.pic_name,
        d.pic_email,
        d.pic_phone,
        d.event_name,
        d.event_genre,
        d.event_city,
        d.event_venue,
        d.estimated_capacity,
        d.event_date,
        d.event_time,
        d.poster_url,
        d.event_description,
        JSON.stringify(d.ticket_categories_draft),
        d.eo_notes,
        d.banner_title,
        d.banner_image,
        id,
      ]
    );

    await client.query(
      `
      INSERT INTO partnership_logs (
        submission_id, actor_id, actor_role, action, from_status, to_status, note
      )
      VALUES ($1, $2, 'user', 'resubmitted', 'revision_requested', 'pending', $3)
      `,
      [
        id,
        req.user.id,
        d.eo_notes || "Pengajuan direvisi dan dikirim ulang oleh penyelenggara.",
      ]
    );

    await notifyAdmins(
      client,
      `Revisi Pengajuan Dikirim Ulang (${existing.submission_code})`,
      `${d.eo_name} telah memperbarui pengajuan event "${d.event_name}".`
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics([
      { ...updateRes.rows[0], package_includes_banner: pkgInfo.includes_banner },
    ]);
    res.json({
      success: true,
      message: "Revisi berhasil dikirim ulang dan kembali menunggu review Admin.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Resubmit Partnership Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengirim ulang pengajuan",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 7. ADMIN: MINTA REVISI PENGAJUAN
// ==========================================
const requestRevision = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const adminNote = String(req.body.admin_note || "").trim();
    if (!adminNote) {
      return res.status(400).json({
        success: false,
        message: "Catatan revisi wajib diisi agar penyelenggara tahu bagian yang perlu diperbaiki",
      });
    }

    await client.query("BEGIN");

    const existingRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (existingRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const existing = existingRes.rows[0];
    if (!["pending", "revision_requested"].includes(existing.status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pengajuan yang sudah disetujui atau ditolak tidak dapat diminta revisi",
      });
    }

    const updateRes = await client.query(
      `
      UPDATE partnership_submissions
      SET
        status = 'revision_requested',
        admin_note = $1,
        reviewed_by = $2,
        reviewed_at = NOW()
      WHERE id = $3
      RETURNING *
      `,
      [adminNote, req.user.id, id]
    );

    await client.query(
      `
      INSERT INTO partnership_logs (
        submission_id, actor_id, actor_role, action, from_status, to_status, note
      )
      VALUES ($1, $2, 'admin', 'revision_requested', $3, 'revision_requested', $4)
      `,
      [id, req.user.id, existing.status, adminNote]
    );

    await client.query(
      `INSERT INTO notifications (user_id, title, message) VALUES ($1, $2, $3)`,
      [
        existing.user_id,
        `Perlu Revisi: ${existing.event_name}`,
        `Pengajuan ${existing.submission_code} memerlukan perbaikan: ${adminNote}`,
      ]
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics([updateRes.rows[0]]);
    res.json({
      success: true,
      message: "Permintaan revisi berhasil dikirim ke penyelenggara.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Request Revision Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal mengirim permintaan revisi",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 8. ADMIN: TOLAK PENGAJUAN
// ==========================================
const rejectSubmission = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const adminNote = String(req.body.admin_note || "").trim();
    if (!adminNote) {
      return res.status(400).json({
        success: false,
        message: "Alasan penolakan wajib diisi",
      });
    }

    await client.query("BEGIN");

    const existingRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (existingRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const existing = existingRes.rows[0];
    if (!["pending", "revision_requested"].includes(existing.status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pengajuan yang sudah final tidak dapat ditolak ulang",
      });
    }

    const updateRes = await client.query(
      `
      UPDATE partnership_submissions
      SET
        status = 'rejected',
        admin_note = $1,
        reviewed_by = $2,
        reviewed_at = NOW()
      WHERE id = $3
      RETURNING *
      `,
      [adminNote, req.user.id, id]
    );

    await client.query(
      `
      INSERT INTO partnership_logs (
        submission_id, actor_id, actor_role, action, from_status, to_status, note
      )
      VALUES ($1, $2, 'admin', 'rejected', $3, 'rejected', $4)
      `,
      [id, req.user.id, existing.status, adminNote]
    );

    await client.query(
      `INSERT INTO notifications (user_id, title, message) VALUES ($1, $2, $3)`,
      [
        existing.user_id,
        `Pengajuan Ditolak: ${existing.event_name}`,
        `Pengajuan ${existing.submission_code} ditolak dengan alasan: ${adminNote}`,
      ]
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics([updateRes.rows[0]]);
    res.json({
      success: true,
      message: "Pengajuan kerja sama telah ditolak.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Reject Submission Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal menolak pengajuan",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 9. ADMIN: SETUJUI -> BUAT ORGANIZER + DRAFT EVENT + INVOICE MIDTRANS
// ==========================================
const approveSubmission = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const adminNote = req.body.admin_note
      ? String(req.body.admin_note).trim()
      : "Pengajuan disetujui. Silakan selesaikan pembayaran paket kerja sama via Midtrans agar event langsung dipublikasikan.";

    await client.query("BEGIN");

    const existingRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (existingRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const existing = existingRes.rows[0];
    if (!["pending", "revision_requested"].includes(existing.status)) {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pengajuan yang sudah final tidak dapat disetujui ulang",
      });
    }

    // 1. Cari atau buat organizer terkait akun user
    let organizerId = existing.organizer_id;
    if (!organizerId) {
      const existingOrg = await client.query(
        `SELECT id FROM organizers WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [existing.user_id]
      );

      if (existingOrg.rows.length > 0) {
        organizerId = existingOrg.rows[0].id;
        await client.query(
          `
          UPDATE organizers
          SET
            name = COALESCE($1, name),
            company_name = COALESCE($2, company_name),
            email = COALESCE($3, email),
            phone = COALESCE($4, phone),
            updated_at = NOW()
          WHERE id = $5
          `,
          [
            existing.eo_name,
            existing.company_name,
            existing.pic_email,
            existing.pic_phone,
            organizerId,
          ]
        );
      } else {
        const orgInsert = await client.query(
          `
          INSERT INTO organizers (user_id, name, company_name, email, phone)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING id
          `,
          [
            existing.user_id,
            existing.eo_name,
            existing.company_name || null,
            existing.pic_email,
            existing.pic_phone,
          ]
        );
        organizerId = orgInsert.rows[0].id;
      }
    }

    // 2. Buat record event baru berstatus 'draft' (akan auto-published setelah bayar lunas)
    const eventDescription = existing.event_genre
      ? `${existing.event_description}\n\nGenre: ${existing.event_genre}`
      : existing.event_description;

    const eventInsert = await client.query(
      `
      INSERT INTO events (
        organizer_id,
        name,
        description,
        poster,
        city,
        venue,
        capacity,
        event_date,
        event_time,
        status
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft')
      RETURNING *
      `,
      [
        organizerId,
        existing.event_name,
        eventDescription,
        existing.poster_url || null,
        existing.event_city,
        existing.event_venue,
        existing.estimated_capacity || null,
        existing.event_date,
        existing.event_time || null,
      ]
    );
    const createdEvent = eventInsert.rows[0];

    // 3. Masukkan rancangan kategori tiket ke tabel ticket_categories
    const draftCategories = Array.isArray(existing.ticket_categories_draft)
      ? existing.ticket_categories_draft
      : [];

    for (const cat of draftCategories) {
      await client.query(
        `
        INSERT INTO ticket_categories (event_id, name, price, stock, description)
        VALUES ($1, $2, $3, $4, $5)
        `,
        [
          createdEvent.id,
          cat.name,
          Number(cat.price) || 0,
          parseInt(cat.stock, 10) || 1,
          cat.description || null,
        ]
      );
    }

    // 4. Buat invoice & Midtrans Snap token (prefix PTR-INV- agar terpisah dari order tiket)
    const invoiceCode = generatePartnershipInvoiceCode();
    const snapToken = await createMidtransSnapToken({
      invoiceCode,
      amount: existing.package_price,
      submission: existing,
      packageName: existing.package_name,
    });

    // 5. Perbarui pengajuan: approved + unpaid (menunggu pelunasan Midtrans)
    const updateRes = await client.query(
      `
      UPDATE partnership_submissions
      SET
        status = 'approved',
        organizer_id = $1,
        event_id = $2,
        invoice_code = $3,
        payment_status = 'unpaid',
        snap_token = $4,
        admin_note = $5,
        reviewed_by = $6,
        reviewed_at = NOW()
      WHERE id = $7
      RETURNING *
      `,
      [
        organizerId,
        createdEvent.id,
        invoiceCode,
        snapToken,
        adminNote,
        req.user.id,
        id,
      ]
    );

    await client.query(
      `
      INSERT INTO partnership_logs (
        submission_id, actor_id, actor_role, action, from_status, to_status, note
      )
      VALUES
        ($1, $2, 'admin', 'approved', $3, 'approved', $4),
        ($1, $2, 'admin', 'invoiced', 'approved', 'approved', $5)
      `,
      [
        id,
        req.user.id,
        existing.status,
        adminNote,
        `Tagihan paket ${invoiceCode} diterbitkan (menunggu pembayaran via Midtrans).`,
      ]
    );

    await client.query(
      `INSERT INTO notifications (user_id, title, message) VALUES ($1, $2, $3)`,
      [
        existing.user_id,
        `Pengajuan Disetujui — Menunggu Pembayaran (${invoiceCode})`,
        `Pengajuan ${existing.submission_code} untuk event "${existing.event_name}" telah disetujui! Silakan lakukan pembayaran paket melalui halaman Status Pengajuan agar event otomatis dipublikasikan.`,
      ]
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics([
      { ...updateRes.rows[0], event_status: createdEvent.status },
    ]);

    res.json({
      success: true,
      message:
        "Pengajuan disetujui. Draft event & tagihan Midtrans telah diterbitkan (event otomatis tayang setelah pembayaran lunas).",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Approve Submission Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal menyetujui pengajuan",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 10. REALTIME PAYMENT STATUS CHECK & SYNC MIDTRANS
// ==========================================
const getPaymentStatus = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    const initialRes = await pool.query(
      `SELECT * FROM partnership_submissions WHERE id = $1`,
      [id]
    );

    if (initialRes.rows.length === 0) {
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const initial = initialRes.rows[0];
    if (req.user.role !== "admin" && initial.user_id !== req.user.id) {
      return res.status(403).json({
        success: false,
        message: "Anda tidak memiliki izin melihat status pembayaran ini",
      });
    }

    if (
      initial.status === "approved" &&
      initial.payment_status !== "paid" &&
      initial.invoice_code &&
      !String(initial.snap_token || "").startsWith("DEMO-SNAP-")
    ) {
      try {
        const statusResponse = await coreApi.transaction.status(initial.invoice_code);
        const txStatus = statusResponse?.transaction_status;
        const fraudStatus = statusResponse?.fraud_status;

        const isSettled =
          txStatus === "settlement" ||
          (txStatus === "capture" && (fraudStatus === "accept" || !fraudStatus));
        const isFailed = ["cancel", "deny", "expire"].includes(txStatus);

        if (isSettled || isFailed) {
          const client = await pool.connect();
          try {
            await client.query("BEGIN");
            const lockedRes = await client.query(
              `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
              [id]
            );
            const locked = lockedRes.rows[0];
            if (isSettled && locked && locked.payment_status !== "paid") {
              await settlePartnershipPayment(client, locked, {
                paymentMethod: statusResponse.payment_type || "midtrans",
                transactionId:
                  statusResponse.transaction_id || initial.invoice_code,
              });
            } else if (isFailed && locked && locked.payment_status !== "paid") {
              const nextPayStatus = txStatus === "expire" ? "expired" : "failed";
              await client.query(
                `UPDATE partnership_submissions SET payment_status = $1 WHERE id = $2`,
                [nextPayStatus, id]
              );
              await client.query(
                `
                INSERT INTO partnership_logs (
                  submission_id, actor_id, actor_role, action, from_status, to_status, note
                )
                VALUES ($1, $2, 'user', 'payment_failed', 'approved', 'approved', $3)
                `,
                [
                  id,
                  locked.user_id,
                  `Status pembayaran Midtrans: ${txStatus}. Silakan buat ulang token pembayaran.`,
                ]
              );
            }
            await client.query("COMMIT");
          } catch (syncErr) {
            await client.query("ROLLBACK");
            console.error("Sync Partnership Midtrans Error:", syncErr);
          } finally {
            client.release();
          }
        }
      } catch {
        // Order belum tercatat di Midtrans atau belum dibayar -> abaikan
      }
    }

    // Kembalikan detail terbaru termasuk event_status & banner
    req.params.id = id;
    const finalRes = await pool.query(
      `
      SELECT
        ps.*,
        COALESCE(cp.includes_banner, false) AS package_includes_banner,
        e.status AS event_status,
        b.is_active AS banner_is_active
      FROM partnership_submissions ps
      LEFT JOIN cooperation_packages cp ON cp.id = ps.package_id
      LEFT JOIN events e ON e.id = ps.event_id
      LEFT JOIN banners b ON b.id = ps.banner_id
      WHERE ps.id = $1
      `,
      [id]
    );
    const enriched = await attachLogsAndMetrics(finalRes.rows);

    res.json({
      success: true,
      data: {
        ...enriched[0],
        client_key: clientKey,
      },
    });
  } catch (error) {
    console.error("Get Partnership Payment Status Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal memeriksa status pembayaran paket",
    });
  }
};

// ==========================================
// 11. BUAT ULANG TOKEN MIDTRANS JIKA EXPIRED / GAGAL
// ==========================================
const recreatePaymentToken = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    await client.query("BEGIN");
    const lockedRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (lockedRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const sub = lockedRes.rows[0];
    if (req.user.role !== "admin" && sub.user_id !== req.user.id) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        success: false,
        message: "Anda tidak memiliki izin mengakses pembayaran ini",
      });
    }

    if (sub.status !== "approved") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pembayaran hanya tersedia setelah pengajuan disetujui Admin",
      });
    }

    if (sub.payment_status === "paid") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Tagihan paket kerja sama ini sudah lunas",
      });
    }

    const newInvoiceCode = generatePartnershipInvoiceCode();
    const newSnapToken = await createMidtransSnapToken({
      invoiceCode: newInvoiceCode,
      amount: sub.package_price,
      submission: sub,
      packageName: sub.package_name,
    });

    const upd = await client.query(
      `
      UPDATE partnership_submissions
      SET
        invoice_code = $1,
        snap_token = $2,
        payment_status = 'unpaid'
      WHERE id = $3
      RETURNING *
      `,
      [newInvoiceCode, newSnapToken, id]
    );

    await client.query("COMMIT");

    const enriched = await attachLogsAndMetrics(upd.rows);
    res.json({
      success: true,
      message: "Token pembayaran Midtrans baru berhasil dibuat.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Recreate Partnership Payment Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal membuat ulang token pembayaran",
    });
  } finally {
    client.release();
  }
};

// ==========================================
// 12. SIMULASI PEMBAYARAN SANDBOX (KHUSUS DEMO/DEV)
// ==========================================
const simulatePartnershipPayment = async (req, res) => {
  const client = await pool.connect();
  try {
    const { id } = req.params;
    if (!isUUID(id)) {
      return res.status(400).json({ success: false, message: "ID pengajuan tidak valid" });
    }

    await client.query("BEGIN");
    const lockedRes = await client.query(
      `SELECT * FROM partnership_submissions WHERE id = $1 FOR UPDATE`,
      [id]
    );

    if (lockedRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return res.status(404).json({ success: false, message: "Pengajuan tidak ditemukan" });
    }

    const sub = lockedRes.rows[0];
    if (req.user.role !== "admin" && sub.user_id !== req.user.id) {
      await client.query("ROLLBACK");
      return res.status(403).json({
        success: false,
        message: "Anda tidak memiliki izin memproses pembayaran ini",
      });
    }

    if (sub.status !== "approved") {
      await client.query("ROLLBACK");
      return res.status(400).json({
        success: false,
        message: "Pengajuan belum disetujui Admin",
      });
    }

    const { updatedSubmission, bannerCreated } = await settlePartnershipPayment(
      client,
      sub,
      {
        paymentMethod: "midtrans_sandbox_sim",
        transactionId: `SIM-PTR-${Date.now()}`,
      }
    );

    await client.query("COMMIT");

    const finalRes = await pool.query(
      `
      SELECT
        ps.*,
        COALESCE(cp.includes_banner, false) AS package_includes_banner,
        e.status AS event_status,
        b.is_active AS banner_is_active
      FROM partnership_submissions ps
      LEFT JOIN cooperation_packages cp ON cp.id = ps.package_id
      LEFT JOIN events e ON e.id = ps.event_id
      LEFT JOIN banners b ON b.id = ps.banner_id
      WHERE ps.id = $1
      `,
      [updatedSubmission.id]
    );
    const enriched = await attachLogsAndMetrics(finalRes.rows);

    res.json({
      success: true,
      message: bannerCreated
        ? "Pembayaran paket lunas! Event dan banner iklan homepage otomatis dipublikasikan."
        : "Pembayaran paket lunas! Event otomatis dipublikasikan di TixGoo.",
      data: enriched[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Simulate Partnership Payment Error:", error);
    res.status(500).json({
      success: false,
      message: "Gagal memproses simulasi pembayaran",
    });
  } finally {
    client.release();
  }
};

module.exports = {
  uploadPoster,
  uploadBanner,
  createSubmission,
  getMySubmissions,
  getAllSubmissions,
  getSubmissionById,
  resubmitSubmission,
  requestRevision,
  rejectSubmission,
  approveSubmission,
  getPaymentStatus,
  recreatePaymentToken,
  simulatePartnershipPayment,
  settlePartnershipPayment,
};
