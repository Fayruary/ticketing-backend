const express = require("express");
const router = express.Router();

const auth = require("../middleware/auth");
const checkRole = require("../middleware/role");
const upload = require("../middleware/upload");

const {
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
} = require("../controllers/partnershipController");

// User & Admin: Upload poster event untuk pengajuan
router.post(
  "/upload-poster",
  auth,
  upload.handleUploadError(upload.uploadEventPoster),
  uploadPoster
);

// User & Admin: Upload gambar banner (khusus materi pengajuan paket 3 & 6 bulan)
router.post(
  "/upload-banner",
  auth,
  upload.handleUploadError(upload.single("image")),
  uploadBanner
);

// User: Kirim pengajuan kerja sama baru
router.post("/", auth, createSubmission);

// User: Daftar pengajuan & monitoring perkembangan event milik akun login
router.get("/my", auth, getMySubmissions);

// Admin: Daftar seluruh pengajuan EO (mendukung ?status=&payment_status=&search=)
router.get("/", auth, checkRole("admin"), getAllSubmissions);

// Owner / Admin: Detail pengajuan
router.get("/:id", auth, getSubmissionById);

// Owner / Admin: Sinkronisasi & cek status pembayaran paket via Midtrans
router.get("/:id/payment-status", auth, getPaymentStatus);

// Owner / Admin: Buat ulang token Midtrans jika kadaluarsa/gagal
router.post("/:id/recreate-payment", auth, recreatePaymentToken);

// Owner / Admin: Simulasi pembayaran Midtrans Sandbox (untuk demo/testing)
router.post("/:id/simulate-payment", auth, simulatePartnershipPayment);

// User: Perbarui & kirim ulang pengajuan (hanya saat status revision_requested)
router.put("/:id", auth, resubmitSubmission);

// Admin: 3 aksi review pengajuan (Setujui, Minta Revisi, Tolak)
router.post("/:id/approve", auth, checkRole("admin"), approveSubmission);
router.post("/:id/request-revision", auth, checkRole("admin"), requestRevision);
router.post("/:id/reject", auth, checkRole("admin"), rejectSubmission);

module.exports = router;
