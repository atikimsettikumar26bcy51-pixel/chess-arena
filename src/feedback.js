
const express = require("express");
const crypto = require("crypto");
const { Pool } = require("pg");

const router = express.Router();

router.use(express.json({ limit: "10kb" }));

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.NODE_ENV === "production"
        ? { rejectUnauthorized: false }
        : undefined
    })
  : null;

const SESSION_COOKIE = "chessarena_admin";
const SESSION_DURATION = 8 * 60 * 60 * 1000;

const loginAttempts = new Map();
const feedbackAttempts = new Map();

const databaseReady = pool
  ? pool.query(`
      CREATE TABLE IF NOT EXISTS feedback (
        id BIGSERIAL PRIMARY KEY,
        message TEXT NOT NULL,
        room_code VARCHAR(6),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        resolved BOOLEAN NOT NULL DEFAULT FALSE
      )
    `)
  : Promise.resolve();

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }

  const first = Buffer.from(a);
  const second = Buffer.from(b);

  return first.length === second.length &&
    crypto.timingSafeEqual(first, second);
}

// Read cookies directly from the request.
function getCookie(req, name) {
  const cookieHeader = req.headers.cookie;

  if (!cookieHeader) return null;

  const cookies = cookieHeader.split(";");

  for (const cookie of cookies) {
    const separator = cookie.indexOf("=");

    if (separator === -1) continue;

    const cookieName = cookie.slice(0, separator).trim();
    const cookieValue = cookie.slice(separator + 1).trim();

    if (cookieName === name) {
      try {
        return decodeURIComponent(cookieValue);
      } catch {
        return cookieValue;
      }
    }
  }

  return null;
}

function getSecret() {
  return process.env.ADMIN_SESSION_SECRET || "";
}

function createSession(username) {
  const payload = Buffer.from(JSON.stringify({
    username,
    expires: Date.now() + SESSION_DURATION
  })).toString("base64url");

  const signature = crypto
    .createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url");

  return `${payload}.${signature}`;
}

function verifySession(token) {
  if (!token || !getSecret()) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [payload, signature] = parts;

  const expectedSignature = crypto
    .createHmac("sha256", getSecret())
    .update(payload)
    .digest("base64url");

  if (!safeEqual(signature, expectedSignature)) return false;

  try {
    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    );

    return (
      data.username === process.env.ADMIN_USERNAME &&
      Number.isFinite(data.expires) &&
      data.expires > Date.now()
    );
  } catch {
    return false;
  }
}

function requireDatabase(req, res, next) {
  if (!pool) {
    return res.status(503).json({
      success: false,
      message: "Feedback storage is not configured yet."
    });
  }

  next();
}

function requireAdmin(req, res, next) {
  const token = getCookie(req, SESSION_COOKIE);

  if (!verifySession(token)) {
    return res.status(401).json({
      success: false,
      message: "Please log in as administrator."
    });
  }

  next();
}

function checkSameOrigin(req, res, next) {
  const origin = req.get("origin");

  if (origin) {
    try {
      const originUrl = new URL(origin);
      const expectedHost = req.get("host");

      if (originUrl.host !== expectedHost) {
        return res.status(403).json({
          success: false,
          message: "Request origin not allowed."
        });
      }
    } catch {
      return res.status(403).json({
        success: false,
        message: "Invalid request origin."
      });
    }
  }

  next();
}

function rateLimit(map, key, maximum, windowMs) {
  const now = Date.now();
  const entry = map.get(key);

  if (!entry || now - entry.start > windowMs) {
    map.set(key, { start: now, count: 1 });
    return true;
  }

  if (entry.count >= maximum) return false;

  entry.count++;
  return true;
}

// PUBLIC FEEDBACK SUBMISSION
router.post("/feedback", requireDatabase, async (req, res) => {
  try {
    const ip = req.ip || "unknown";

    if (!rateLimit(feedbackAttempts, ip, 5, 10 * 60 * 1000)) {
      return res.status(429).json({
        success: false,
        message: "Too many reports. Please try again later."
      });
    }

    await databaseReady;

    const message = typeof req.body?.message === "string"
      ? req.body.message.trim()
      : "";

    const roomCode = typeof req.body?.roomCode === "string"
      ? req.body.roomCode.trim().toUpperCase()
      : "";

    if (message.length < 5 || message.length > 1000) {
      return res.status(400).json({
        success: false,
        message: "Your report must contain between 5 and 1000 characters."
      });
    }

    if (roomCode && !/^[A-HJ-NP-Z2-9]{6}$/.test(roomCode)) {
      return res.status(400).json({
        success: false,
        message: "Invalid room code."
      });
    }

    const result = await pool.query(
      `INSERT INTO feedback (message, room_code)
       VALUES ($1, $2)
       RETURNING id`,
      [message, roomCode || null]
    );

    res.json({
      success: true,
      message: "Thank you! Your report has been submitted.",
      id: result.rows[0].id
    });
  } catch (error) {
    console.error("Feedback submission error:", error);

    res.status(500).json({
      success: false,
      message: "Could not submit your report. Please try again."
    });
  }
});

// ADMIN LOGIN
router.post("/admin/login", requireDatabase, checkSameOrigin, async (req, res) => {
  try {
    await databaseReady;

    const ip = req.ip || "unknown";

    if (!rateLimit(loginAttempts, ip, 5, 15 * 60 * 1000)) {
      return res.status(429).json({
        success: false,
        message: "Too many login attempts. Try again later."
      });
    }

    const username = req.body?.username;
    const password = req.body?.password;

    const correctUsername = process.env.ADMIN_USERNAME;
    const correctPassword = process.env.ADMIN_PASSWORD;

    if (
      !getSecret() ||
      getSecret().length < 32 ||
      !correctUsername ||
      !correctPassword
    ) {
      return res.status(503).json({
        success: false,
        message: "Admin credentials are not configured correctly."
      });
    }

    if (
      !safeEqual(username, correctUsername) ||
      !safeEqual(password, correctPassword)
    ) {
      return res.status(401).json({
        success: false,
        message: "Incorrect username or password."
      });
    }

    res.cookie(SESSION_COOKIE, createSession(correctUsername), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "strict",
      maxAge: SESSION_DURATION,
      path: "/api/admin"
    });

    res.json({ success: true });
  } catch (error) {
    console.error("Admin login error:", error);

    res.status(500).json({
      success: false,
      message: "Login failed."
    });
  }
});

// CHECK ADMIN SESSION
router.get("/admin/session", requireDatabase, requireAdmin, (req, res) => {
  res.json({ success: true });
});

// ADMIN LOGOUT
router.post("/admin/logout", checkSameOrigin, (req, res) => {
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/api/admin"
  });

  res.json({ success: true });
});

// GET REPORTS
router.get("/admin/feedback", requireDatabase, requireAdmin, async (req, res) => {
  try {
    await databaseReady;

    const status = req.query.status;

    let query = `
      SELECT id, message, room_code, created_at, resolved
      FROM feedback
    `;

    if (status === "open") {
      query += " WHERE resolved = FALSE";
    } else if (status === "resolved") {
      query += " WHERE resolved = TRUE";
    }

    query += " ORDER BY created_at DESC LIMIT 500";

    const result = await pool.query(query);

    res.json({
      success: true,
      reports: result.rows
    });
  } catch (error) {
    console.error("Loading reports error:", error);

    res.status(500).json({
      success: false,
      message: "Could not load reports."
    });
  }
});

// MARK REPORT RESOLVED / UNRESOLVED
router.patch(
  "/admin/feedback/:id",
  requireDatabase,
  requireAdmin,
  checkSameOrigin,
  async (req, res) => {
    try {
      await databaseReady;

      const id = Number(req.params.id);
      const resolved = req.body?.resolved;

      if (
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        typeof resolved !== "boolean"
      ) {
        return res.status(400).json({
          success: false,
          message: "Invalid report update."
        });
      }

      const result = await pool.query(
        `UPDATE feedback
         SET resolved = $1
         WHERE id = $2
         RETURNING id`,
        [resolved, id]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Report not found."
        });
      }

      res.json({ success: true });
    } catch (error) {
      console.error("Updating report error:", error);

      res.status(500).json({
        success: false,
        message: "Could not update report."
      });
    }
  }
);

// DELETE REPORT
router.delete(
  "/admin/feedback/:id",
  requireDatabase,
  requireAdmin,
  checkSameOrigin,
  async (req, res) => {
    try {
      await databaseReady;

      const id = Number(req.params.id);

      if (!Number.isSafeInteger(id) || id <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid report ID."
        });
      }

      const result = await pool.query(
        "DELETE FROM feedback WHERE id = $1 RETURNING id",
        [id]
      );

      if (!result.rowCount) {
        return res.status(404).json({
          success: false,
          message: "Report not found."
        });
      }

      res.json({ success: true });
    } catch (error) {
      console.error("Deleting report error:", error);

      res.status(500).json({
        success: false,
        message: "Could not delete report."
      });
    }
  }
);

// Clean expired rate-limit entries periodically.
setInterval(() => {
  const cutoff = Date.now() - 20 * 60 * 1000;

  for (const map of [loginAttempts, feedbackAttempts]) {
    for (const [key, entry] of map.entries()) {
      if (entry.start < cutoff) map.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();

module.exports = router;
