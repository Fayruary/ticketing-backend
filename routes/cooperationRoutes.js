const express = require("express");
const router = express.Router();

const optionalAuth = require("../middleware/optionalAuth");
const {
  submitCooperation,
  getCooperationStatus,
  simulateCooperationPayment,
} = require("../controllers/cooperationController");

// Submit pengajuan event kerja sama + kategori tiket + transaksi Midtrans
router.post("/submit", optionalAuth, submitCooperation);

// Cek status pembayaran pengajuan kerja sama
router.get("/:id/status", optionalAuth, getCooperationStatus);

// Simulasi pembayaran Midtrans Sandbox untuk paket kerja sama
router.post("/:id/simulate-payment", optionalAuth, simulateCooperationPayment);

module.exports = router;
