/**
 * End-to-end integration test for Partnership Submissions & Admin Review.
 * Cleans up all created records selectively by ID in finally block.
 */
const assert = require("assert");
const crypto = require("crypto");
const http = require("http");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const pool = require("../config/db");
const { serverKey } = require("../config/midtrans");
const app = require("../app");

async function callApi(baseUrl, method, urlPath, token, body) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function runTests() {
  const testRunId = `test-${Date.now()}`;
  const createdUserIds = [];
  const createdSubmissionIds = [];
  const createdEventIds = [];
  const createdOrganizerIds = [];
  const createdBannerIds = [];

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const hash = await bcrypt.hash("testpass123", 10);

    // Create 1 test admin and 2 test users
    const adminRes = await pool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ($1, $2, '08111111111', $3, 'admin') RETURNING id, name, email, role`,
      ["Test Admin Partner", `${testRunId}-admin@tixgoo.local`, hash]
    );
    const userARes = await pool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ($1, $2, '08222222222', $3, 'user') RETURNING id, name, email, role`,
      ["Test EO User A", `${testRunId}-usera@tixgoo.local`, hash]
    );
    const userBRes = await pool.query(
      `INSERT INTO users (name, email, phone, password, role)
       VALUES ($1, $2, '08333333333', $3, 'user') RETURNING id, name, email, role`,
      ["Test EO User B", `${testRunId}-userb@tixgoo.local`, hash]
    );

    const adminUser = adminRes.rows[0];
    const userA = userARes.rows[0];
    const userB = userBRes.rows[0];
    createdUserIds.push(adminUser.id, userA.id, userB.id);

    const sign = (u) =>
      jwt.sign({ id: u.id, name: u.name, email: u.email, role: u.role }, process.env.JWT_SECRET, {
        expiresIn: "15m",
      });
    const adminToken = sign(adminUser);
    const tokenA = sign(userA);
    const tokenB = sign(userB);

    // Get real package_ids (non-banner vs 3/6-month banner-eligible)
    const nonBannerPkgRes = await pool.query(
      `SELECT id, price FROM cooperation_packages WHERE includes_banner = false ORDER BY id ASC LIMIT 1`
    );
    const bannerPkgRes = await pool.query(
      `SELECT id, price FROM cooperation_packages WHERE includes_banner = true ORDER BY id ASC LIMIT 1`
    );
    const packageId = nonBannerPkgRes.rows.length > 0 ? Number(nonBannerPkgRes.rows[0].id) : 1;
    const bannerPackageId = bannerPkgRes.rows.length > 0 ? Number(bannerPkgRes.rows[0].id) : null;

    const basePayload = {
      package_id: packageId,
      eo_name: "Harmoni Live EO",
      company_name: "PT Harmoni Kreasi",
      pic_name: "Budi Santoso",
      pic_email: "budi@harmoni.local",
      pic_phone: "081234567890",
      event_name: `Konser Uji ${testRunId}`,
      event_genre: "Pop",
      event_city: "Jakarta",
      event_venue: "Istora Senayan",
      estimated_capacity: 5000,
      event_date: "2027-06-15",
      event_time: "19:30",
      poster_url: "https://images.unsplash.com/photo-1470225620780-dba8ba36b745",
      event_description: "Konser pengujian end-to-end sistem partnership.",
      ticket_categories_draft: [
        { name: "Festival", price: 250000, stock: 300 },
        { name: "VIP", price: 650000, stock: 100 },
      ],
      eo_notes: "Mohon ditinjau.",
    };

    // 0. Guard: Non-banner package (1 bulan / per event) must reject banner payload
    const rejectBannerRes = await callApi(baseUrl, "POST", "/api/partnerships", tokenA, {
      ...basePayload,
      banner_title: "Banner Ilegal Paket Non-Banner",
      banner_image: "/uploads/banners/illegal.png",
    });
    assert.strictEqual(
      rejectBannerRes.status,
      400,
      `Expected 400 when attaching banner to non-banner package, got ${rejectBannerRes.status}`
    );

    // 1. User A submits partnership -> status 'pending'
    const submitRes = await callApi(baseUrl, "POST", "/api/partnerships", tokenA, basePayload);
    assert.strictEqual(submitRes.status, 201, `Expected 201 submit, got ${submitRes.status}: ${JSON.stringify(submitRes.json)}`);
    const sub1 = submitRes.json.data;
    createdSubmissionIds.push(sub1.id);
    assert.strictEqual(sub1.status, "pending");
    assert.strictEqual(sub1.logs.length, 1);
    assert.strictEqual(sub1.logs[0].action, "submitted");

    // 2. Ownership security: User B cannot view or edit User A's submission
    const userBRead = await callApi(baseUrl, "GET", `/api/partnerships/${sub1.id}`, tokenB);
    assert.strictEqual(userBRead.status, 403);
    const userBEdit = await callApi(baseUrl, "PUT", `/api/partnerships/${sub1.id}`, tokenB, basePayload);
    assert.strictEqual(userBEdit.status, 403);

    // 3. Role security: User A cannot view all submissions or approve own submission
    const userAListAll = await callApi(baseUrl, "GET", "/api/partnerships", tokenA);
    assert.strictEqual(userAListAll.status, 403);
    const userASelfApprove = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/approve`, tokenA, {});
    assert.strictEqual(userASelfApprove.status, 403);

    // 4. Admin lists submissions
    const adminList = await callApi(baseUrl, "GET", "/api/partnerships", adminToken);
    assert.strictEqual(adminList.status, 200);
    assert.ok(adminList.json.data.counts.pending >= 1);
    assert.ok(adminList.json.data.submissions.some((s) => s.id === sub1.id));

    // 5. Validation: Admin cannot request revision without admin_note
    const revNoNote = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/request-revision`, adminToken, {
      admin_note: "   ",
    });
    assert.strictEqual(revNoNote.status, 400);

    // 6. Admin requests revision -> status 'revision_requested'
    const revOk = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/request-revision`, adminToken, {
      admin_note: "Harap tambahkan kategori VVIP dan perjelas kapasitas.",
    });
    assert.strictEqual(revOk.status, 200);
    assert.strictEqual(revOk.json.data.status, "revision_requested");

    // 7. User A resubmits revision -> back to 'pending', revision_count = 1
    const resubRes = await callApi(baseUrl, "PUT", `/api/partnerships/${sub1.id}`, tokenA, {
      ...basePayload,
      estimated_capacity: 6000,
      eo_notes: "Kapasitas dan kategori sudah dilengkapi.",
    });
    assert.strictEqual(resubRes.status, 200);
    assert.strictEqual(resubRes.json.data.status, "pending");
    assert.strictEqual(resubRes.json.data.revision_count, 1);

    // 8. Guard: User A cannot resubmit while status is 'pending'
    const illegalResub = await callApi(baseUrl, "PUT", `/api/partnerships/${sub1.id}`, tokenA, basePayload);
    assert.strictEqual(illegalResub.status, 400);

    // 9. Admin approves submission -> status 'approved', payment_status 'unpaid', PTR-INV invoice, draft event
    const approveRes = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/approve`, adminToken, {
      admin_note: "Data lengkap, silakan selesaikan pembayaran paket.",
    });
    assert.strictEqual(approveRes.status, 200, `Approve failed: ${JSON.stringify(approveRes.json)}`);
    const approvedSub = approveRes.json.data;
    assert.strictEqual(approvedSub.status, "approved");
    assert.strictEqual(approvedSub.payment_status, "unpaid");
    assert.ok(String(approvedSub.invoice_code).startsWith("PTR-INV-"), "Invoice must start with PTR-INV-");
    assert.ok(approvedSub.snap_token, "Snap token or fallback token must be issued");
    assert.ok(approvedSub.organizer_id, "Organizer should be created/linked");
    assert.ok(approvedSub.event_id, "Draft event should be created");
    assert.strictEqual(approvedSub.event_status, "draft");
    createdOrganizerIds.push(approvedSub.organizer_id);
    createdEventIds.push(approvedSub.event_id);

    const catCheck = await pool.query(`SELECT * FROM ticket_categories WHERE event_id = $1`, [approvedSub.event_id]);
    assert.strictEqual(catCheck.rows.length, 2, "2 draft categories should be inserted into ticket_categories");

    // 10. Guard: Admin cannot re-review already-approved submission
    const illegalReReview = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/reject`, adminToken, {
      admin_note: "Tes tolak setelah disetujui",
    });
    assert.strictEqual(illegalReReview.status, 400);

    // 11. Guard: Admin cannot manually publish event before partnership payment is settled
    const blockedPublishRes = await callApi(baseUrl, "PATCH", `/api/events/${approvedSub.event_id}/publish`, adminToken);
    assert.strictEqual(
      blockedPublishRes.status,
      400,
      `Expected 400 publishing unpaid partnership event, got ${blockedPublishRes.status}`
    );

    // 11b. Admin payment status filter check for unpaid approved submission
    const adminUnpaidList = await callApi(baseUrl, "GET", "/api/partnerships?payment_status=unpaid", adminToken);
    assert.strictEqual(adminUnpaidList.status, 200);
    assert.ok(adminUnpaidList.json.data.counts.unpaid_approved >= 1);
    assert.ok(adminUnpaidList.json.data.submissions.some((s) => s.id === sub1.id));

    // 11c. Settle payment via simulate-payment on sub1 -> auto-publishes event & keeps no banner
    const simRes = await callApi(baseUrl, "POST", `/api/partnerships/${sub1.id}/simulate-payment`, tokenA, {});
    assert.strictEqual(simRes.status, 200, `Simulate payment failed: ${JSON.stringify(simRes.json)}`);
    assert.strictEqual(simRes.json.data.payment_status, "paid");
    assert.strictEqual(simRes.json.data.event_status, "published");
    assert.strictEqual(simRes.json.data.banner_id, null);

    const myRes = await callApi(baseUrl, "GET", "/api/partnerships/my", tokenA);
    assert.strictEqual(myRes.status, 200);
    const monitored = myRes.json.data.find((s) => s.id === sub1.id);
    assert.strictEqual(monitored.payment_status, "paid");
    assert.strictEqual(monitored.event_status, "published");
    assert.strictEqual(monitored.event_metrics.total_categories, 2);
    assert.strictEqual(monitored.event_metrics.remaining_stock, 400);

    // 11d. Conditional Banner (3/6 Bulan) + Midtrans Webhook Auto-Publish Event & Banner Test
    if (bannerPackageId) {
      const bannerTitle = `Banner Uji ${testRunId}`;
      const bannerImage = "/uploads/banners/test-partnership-banner.png";
      const submitBannerRes = await callApi(baseUrl, "POST", "/api/partnerships", tokenA, {
        ...basePayload,
        package_id: bannerPackageId,
        event_name: `Konser Banner ${testRunId}`,
        banner_title: bannerTitle,
        banner_image: bannerImage,
      });
      assert.strictEqual(
        submitBannerRes.status,
        201,
        `Banner package submit failed: ${JSON.stringify(submitBannerRes.json)}`
      );
      const subBanner = submitBannerRes.json.data;
      createdSubmissionIds.push(subBanner.id);
      assert.strictEqual(subBanner.includes_banner, true);
      assert.strictEqual(subBanner.banner_title, bannerTitle);

      const approveBannerRes = await callApi(baseUrl, "POST", `/api/partnerships/${subBanner.id}/approve`, adminToken, {
        admin_note: "Disetujui dengan slot banner 3/6 bulan.",
      });
      assert.strictEqual(approveBannerRes.status, 200);
      const approvedBannerSub = approveBannerRes.json.data;
      createdEventIds.push(approvedBannerSub.event_id);
      assert.strictEqual(approvedBannerSub.payment_status, "unpaid");
      assert.strictEqual(approvedBannerSub.event_status, "draft");
      assert.strictEqual(approvedBannerSub.banner_id, null);

      const grossAmount = String(Math.round(Number(bannerPkgRes.rows[0].price || 0)));
      const statusCode = "200";
      const sig = crypto
        .createHash("sha512")
        .update(approvedBannerSub.invoice_code + statusCode + grossAmount + serverKey)
        .digest("hex");

      const webhookRes = await callApi(baseUrl, "POST", "/api/payments/notification", null, {
        order_id: approvedBannerSub.invoice_code,
        transaction_status: "settlement",
        status_code: statusCode,
        gross_amount: grossAmount,
        signature_key: sig,
        payment_type: "qris",
        transaction_id: `mid-${testRunId}`,
      });
      assert.strictEqual(webhookRes.status, 200, `Webhook failed: ${JSON.stringify(webhookRes.json)}`);

      const detailAfterPay = await callApi(baseUrl, "GET", `/api/partnerships/${subBanner.id}`, tokenA);
      assert.strictEqual(detailAfterPay.status, 200);
      assert.strictEqual(detailAfterPay.json.data.payment_status, "paid");
      assert.strictEqual(detailAfterPay.json.data.event_status, "published");
      assert.ok(detailAfterPay.json.data.banner_id, "Banner should be auto-created upon payment");
      createdBannerIds.push(detailAfterPay.json.data.banner_id);

      const bannerDbRes = await pool.query(`SELECT * FROM banners WHERE id = $1`, [
        detailAfterPay.json.data.banner_id,
      ]);
      assert.strictEqual(bannerDbRes.rows.length, 1);
      assert.strictEqual(bannerDbRes.rows[0].is_active, true);
      assert.strictEqual(bannerDbRes.rows[0].title, bannerTitle);
      assert.strictEqual(bannerDbRes.rows[0].link_url, `/events/${approvedBannerSub.event_id}`);

      // Idempotency check: repeating webhook must not create duplicate banner
      const repeatWebhook = await callApi(baseUrl, "POST", "/api/payments/notification", null, {
        order_id: approvedBannerSub.invoice_code,
        transaction_status: "settlement",
        status_code: statusCode,
        gross_amount: grossAmount,
        signature_key: sig,
        payment_type: "qris",
        transaction_id: `mid-${testRunId}`,
      });
      assert.strictEqual(repeatWebhook.status, 200);
      const bannerCountRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM banners WHERE link_url = $1`, [
        `/events/${approvedBannerSub.event_id}`,
      ]);
      assert.strictEqual(bannerCountRes.rows[0].cnt, 1, "Idempotent settlement must create exactly 1 banner");
    }

    // 11e. Admin payment_status=paid filter check
    const adminPaidList = await callApi(baseUrl, "GET", "/api/partnerships?payment_status=paid", adminToken);
    assert.strictEqual(adminPaidList.status, 200);
    assert.ok(adminPaidList.json.data.counts.paid_approved >= 1);
    assert.ok(adminPaidList.json.data.submissions.some((s) => s.id === sub1.id));

    // 12. Rejection flow test on a second submission
    const submit2Res = await callApi(baseUrl, "POST", "/api/partnerships", tokenA, {
      ...basePayload,
      event_name: `Konser Tolak ${testRunId}`,
    });
    assert.strictEqual(submit2Res.status, 201);
    const sub2 = submit2Res.json.data;
    createdSubmissionIds.push(sub2.id);

    const rejectNoNote = await callApi(baseUrl, "POST", `/api/partnerships/${sub2.id}/reject`, adminToken, {
      admin_note: "",
    });
    assert.strictEqual(rejectNoNote.status, 400);

    const rejectOk = await callApi(baseUrl, "POST", `/api/partnerships/${sub2.id}/reject`, adminToken, {
      admin_note: "Jadwal bentrok dan izin venue belum lengkap.",
    });
    assert.strictEqual(rejectOk.status, 200);
    assert.strictEqual(rejectOk.json.data.status, "rejected");

    const editRejected = await callApi(baseUrl, "PUT", `/api/partnerships/${sub2.id}`, tokenA, basePayload);
    assert.strictEqual(editRejected.status, 400);

    // 13. Regression check on existing endpoints
    const testDb = await callApi(baseUrl, "GET", "/test-db");
    assert.strictEqual(testDb.status, 200);
    const eventsPublic = await callApi(baseUrl, "GET", "/api/events");
    assert.strictEqual(eventsPublic.status, 200);
    const packagesPublic = await callApi(baseUrl, "GET", "/api/packages");
    assert.strictEqual(packagesPublic.status, 200);
    const bannersActive = await callApi(baseUrl, "GET", "/api/banners/active");
    assert.strictEqual(bannersActive.status, 200);
    const adminDash = await callApi(baseUrl, "GET", "/api/dashboard", adminToken);
    assert.strictEqual(adminDash.status, 200);

    console.log("ALL PARTNERSHIP PAYMENT, BANNER & REGRESSION TESTS PASSED");
  } finally {
    server.close();
    // Selective cleanup in safe dependency order
    if (createdSubmissionIds.length > 0) {
      await pool.query(`DELETE FROM partnership_submissions WHERE id = ANY($1::uuid[])`, [createdSubmissionIds]);
    }
    if (createdBannerIds.length > 0) {
      await pool.query(`DELETE FROM banners WHERE id = ANY($1::int[])`, [createdBannerIds]);
    }
    if (createdEventIds.length > 0) {
      await pool.query(`DELETE FROM ticket_categories WHERE event_id = ANY($1::uuid[])`, [createdEventIds]);
      await pool.query(`DELETE FROM events WHERE id = ANY($1::uuid[])`, [createdEventIds]);
    }
    if (createdOrganizerIds.length > 0) {
      await pool.query(`DELETE FROM organizers WHERE id = ANY($1::uuid[])`, [createdOrganizerIds]);
    }
    if (createdUserIds.length > 0) {
      await pool.query(`DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`, [createdUserIds]);
      await pool.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [createdUserIds]);
    }
    await pool.end();
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
