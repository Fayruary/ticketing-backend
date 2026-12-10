const crypto = require("crypto");
const multer = require("multer");
const path = require("path");
const fs = require("fs");

// Ensure upload directories exist
const uploadDir = path.join(__dirname, "../uploads/banners");
const eventPosterDir = path.join(__dirname, "../uploads/events");

for (const dir of [uploadDir, eventPosterDir]) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// Multer disk storage (Banner - tetap kompatibel dengan bannerRoutes.js)
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, `banner-${uniqueSuffix}${ext}`);
  },
});

// File validation (Banner)
const fileFilter = (req, file, cb) => {
  const allowedExtensions = /jpeg|jpg|png|webp|gif/;
  const ext = allowedExtensions.test(path.extname(file.originalname).toLowerCase());
  const mime = allowedExtensions.test(file.mimetype);

  if (ext && mime) {
    cb(null, true);
  } else {
    cb(new Error("Hanya file gambar (JPG, JPEG, PNG, WEBP, GIF) yang diizinkan!"));
  }
};

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter,
});

// Poster Event Uploader (untuk pengajuan kerja sama & event)
const POSTER_MIME_EXT_MAP = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

const getSafePosterExtension = (file) => {
  const canonicalExt = POSTER_MIME_EXT_MAP[String(file?.mimetype || "").toLowerCase()];
  if (!canonicalExt) return null;
  const origExt = path.extname(path.basename(String(file?.originalname || ""))).toLowerCase();
  const validOrigExts = canonicalExt === ".jpg" ? [".jpg", ".jpeg"] : [canonicalExt];
  return validOrigExts.includes(origExt) ? canonicalExt : null;
};

const eventPosterUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, eventPosterDir);
    },
    filename: (_req, file, cb) => {
      const ext = getSafePosterExtension(file) || ".jpg";
      cb(null, `poster-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (_req, file, cb) => {
    if (getSafePosterExtension(file)) {
      cb(null, true);
    } else {
      cb(new Error("Poster harus berupa gambar JPG, JPEG, PNG, atau WEBP (maksimal 5MB)"));
    }
  },
});

const handleUploadError = (middleware) => (req, res, next) => {
  middleware(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      return res.status(400).json({
        success: false,
        message: "Ukuran file melebihi batas maksimal 5MB",
      });
    }
    return res.status(400).json({
      success: false,
      message: err.message || "File unggahan tidak valid",
    });
  });
};

upload.uploadEventPoster = eventPosterUpload.single("poster");
upload.handleUploadError = handleUploadError;

module.exports = upload;
