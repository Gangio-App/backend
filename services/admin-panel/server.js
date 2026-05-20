const express = require("express");
const { MongoClient, ObjectId } = require("mongodb");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const crypto = require("crypto");
const path = require("path");
const argon2 = require("argon2");
const http = require("http");
const multer = require("multer");
const fs = require("fs");

const app = express();
const PORT = process.env.PORT || 3200;
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://database:27017";
const DB_NAME = "revolt";
const ADMIN_SECRET = process.env.ADMIN_SECRET || "9d06e1cd723234982ab295f9c0a66c51";
const SUPER_ADMIN_IDS = (process.env.SUPER_ADMIN_IDS || "01KKXHS5HN7R9EBBF1QGJFX6RP").split(",");
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, httpOnly: true, maxAge: 24 * 60 * 60 * 1000 },
  })
);

// Configure multer for badge uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadPath = path.join(__dirname, "public", "assets", "badges");
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: function (req, file, cb) {
    // Keep original name but ensure it's safe
    const safeName = file.originalname.replace(/[^a-z0-9_.]/gi, '_').toLowerCase();
    cb(null, safeName);
  }
});

const upload = multer({ 
  storage: storage,
  fileFilter: (req, file, cb) => {
    if (file.mimetype === "image/svg+xml") cb(null, true);
    else cb(new Error("Only SVG files are allowed"), false);
  },
  limits: { fileSize: 1024 * 1024 } // 1MB limit for SVGs
});

let db;

async function connectDB() {
  const client = new MongoClient(MONGODB_URI);
  await client.connect();
  db = client.db(DB_NAME);
  console.log("[Admin Panel] Connected to MongoDB");

  // Initialize badges if empty
  const badgeCount = await db.collection("panel_badges").countDocuments();
  if (badgeCount === 0) {
    const DEFAULT_BADGES = [
      { name: 'Developer', bit: 1, css_class: 'developer' },
      { name: 'Translator', bit: 2, css_class: 'translator' },
      { name: 'Supporter', bit: 4, css_class: 'supporter' },
      { name: 'Responsible Disclosure', bit: 8, css_class: 'developer' },
      { name: 'Founder', bit: 16, css_class: 'founder' },
      { name: 'Platform Mod', bit: 32, css_class: 'moderator' },
      { name: 'Active Supporter', bit: 64, css_class: 'supporter' },
      { name: 'Paw', bit: 128, css_class: 'paw' },
      { name: 'Early Adopter', bit: 256, css_class: 'early' },
      { name: 'Staff Pick', bit: 512, css_class: 'developer' },
      { name: 'Partner', bit: 1024, css_class: 'developer' },
    ];
    await db.collection("panel_badges").insertMany(
      DEFAULT_BADGES.map(b => ({ ...b, _id: crypto.randomUUID(), created_at: new Date() }))
    );
    console.log("[Admin Panel] Initialized default badges");
  }

  // Referral milestone badges are NOT auto-created.
  // Admins assign a `referral_threshold` to any existing badge from the Badge Manager UI.

  // Indexes for referrals
  await db.collection("panel_referrals").createIndex({ referred_id: 1 }, { unique: true });
  await db.collection("panel_referrals").createIndex({ referrer_id: 1 });
}

// Auth middleware
function requireAuth(req, res, next) {
  if (req.session && req.session.authenticated) {
    return next();
  }
  res.status(401).json({ error: "Unauthorized" });
}

function requireStaff(req, res, next) {
  if (req.session && ["super_admin", "admin", "moderator"].includes(req.session.role)) {
    return next();
  }
  res.status(403).json({ error: "Forbidden - Staff required" });
}

function requireAdmin(req, res, next) {
  if (req.session && ["super_admin", "admin"].includes(req.session.role)) {
    return next();
  }
  res.status(403).json({ error: "Forbidden - Admin required" });
}

function requireSuperAdmin(req, res, next) {
  if (req.session && req.session.role === "super_admin") {
    return next();
  }
  res.status(403).json({ error: "Forbidden - Super Admin required" });
}

// ==================== AUTH ROUTES ====================

app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ error: "Email and password required" });
    }

    // Find account by email (case insensitive)
    const account = await db.collection("accounts").findOne({ 
      email_normalised: email.toLowerCase().trim() 
    });

    if (!account) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    // Verify password using argon2
    const isValid = await argon2.verify(account.password, password);
    if (!isValid) {
      return res.status(401).json({ error: "Invalid credentials" });
    }

    const userId = account._id;

    // Verify the user profile exists
    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) {
      return res.status(401).json({ error: "User profile not found" });
    }

    // Check roles
    const isSuperAdmin = SUPER_ADMIN_IDS.includes(userId);
    const isAdmin = user.privileged === true;
    const isModerator = (user.badges && (user.badges & 32)) !== 0;

    if (!isSuperAdmin && !isAdmin && !isModerator) {
      return res.status(403).json({ error: "Not authorized for admin panel" });
    }

    req.session.authenticated = true;
    req.session.userId = userId;
    req.session.username = user.username;
    
    if (isSuperAdmin) req.session.role = "super_admin";
    else if (isAdmin) req.session.role = "admin";
    else req.session.role = "moderator";

    res.json({
      success: true,
      user: {
        id: user._id,
        username: user.username,
        displayName: user.display_name,
        role: req.session.role,
      },
    });
  } catch (err) {
    console.error("[Auth Error]", err);
    res.status(500).json({ error: "Internal error" });
  }
});

app.post("/api/auth/logout", (req, res) => {
  req.session.destroy();
  res.json({ success: true });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({
    userId: req.session.userId,
    username: req.session.username,
    role: req.session.role,
  });
});

// ==================== DASHBOARD ====================

app.get("/api/stats", requireAuth, async (req, res) => {
  try {
    const [users, servers, messages, reports, bans, channels] =
      await Promise.all([
        db.collection("users").countDocuments(),
        db.collection("servers").countDocuments(),
        db.collection("messages").countDocuments(),
        db.collection("safety_reports").countDocuments(),
        db.collection("server_bans").countDocuments(),
        db.collection("channels").countDocuments(),
      ]);

    const pendingReports = await db
      .collection("safety_reports")
      .countDocuments({ status: "Created" });
    const onlineUsers = await db
      .collection("sessions")
      .aggregate([{ $group: { _id: "$user_id" } }, { $count: "total" }])
      .toArray();

    res.json({
      users,
      servers,
      messages,
      reports,
      pendingReports,
      bans,
      channels,
      onlineSessions: onlineUsers[0]?.total || 0,
    });
  } catch (err) {
    console.error("[Stats Error]", err);
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});

// ==================== USER MANAGEMENT ====================

app.get("/api/users", requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 25, search = "", filter = "" } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    let query = {};
    if (search) {
      query.$or = [
        { username: { $regex: search, $options: "i" } },
        { display_name: { $regex: search, $options: "i" } },
        { _id: search },
      ];
    }

    if (filter === "banned") query.flags = { $bitsAllSet: 4 };
    else if (filter === "suspended") query.flags = { $bitsAllSet: 1 };
    else if (filter === "bots") query.bot = { $exists: true };
    else if (filter === "privileged") query.privileged = true;

    const [users, total] = await Promise.all([
      db
        .collection("users")
        .find(query)
        .project({ relations: 0 })
        .sort({ _id: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .toArray(),
      db.collection("users").countDocuments(query),
    ]);

    // Enrich with account emails
    const userIds = users.map((u) => u._id);
    const accounts = await db
      .collection("accounts")
      .find({ _id: { $in: userIds } })
      .project({ password: 0 })
      .toArray();
    const accountMap = {};
    accounts.forEach((a) => (accountMap[a._id] = a));

    const enriched = users.map((u) => ({
      ...u,
      email: accountMap[u._id]?.email || "N/A",
      disabled: accountMap[u._id]?.disabled || false,
      verified:
        accountMap[u._id]?.verification?.status === "Verified" || false,
    }));

    res.json({ users: enriched, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error("[Users Error]", err);
    res.status(500).json({ error: "Failed to fetch users" });
  }
});

app.get("/api/users/:id", requireAuth, async (req, res) => {
  try {
    const user = await db
      .collection("users")
      .findOne({ _id: req.params.id }, { projection: { relations: 0 } });
    if (!user) return res.status(404).json({ error: "User not found" });

    const account = await db
      .collection("accounts")
      .findOne({ _id: req.params.id }, { projection: { password: 0 } });
    const sessions = await db
      .collection("sessions")
      .find({ user_id: req.params.id })
      .toArray();
    const reports = await db
      .collection("safety_reports")
      .find({
        $or: [
          { author_id: req.params.id },
          { "content.id": req.params.id },
        ],
      })
      .toArray();
    const serverMemberships = await db
      .collection("server_members")
      .find({ "_id.user": req.params.id })
      .toArray();

    // Enrich memberships with server names
    const serverIdsForUser = serverMemberships.map((m) => m._id.server);
    const serversForUser =
      serverIdsForUser.length > 0
        ? await db
            .collection("servers")
            .find({ _id: { $in: serverIdsForUser } })
            .project({ name: 1 })
            .toArray()
        : [];
    const serverMap = {};
    serversForUser.forEach((s) => (serverMap[s._id] = s.name));
    serverMemberships.forEach((m) => {
      m.serverName = serverMap[m._id.server] || "Unknown Server";
    });

    const bans = await db
      .collection("server_bans")
      .find({ "_id.user": req.params.id })
      .toArray();

    res.json({
      user,
      account: account || {},
      sessions,
      reports,
      serverMemberships,
      bans,
    });
  } catch (err) {
    console.error("[User Detail Error]", err);
    res.status(500).json({ error: "Failed to fetch user" });
  }
});

// Edit user (badges, flags, privileged)
app.patch("/api/users/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { badges, flags, privileged, display_name } = req.body;
    const update = {};

    if (badges !== undefined) update.badges = parseInt(badges);
    if (flags !== undefined) update.flags = parseInt(flags);
    if (privileged !== undefined) update.privileged = privileged;
    if (display_name !== undefined) update.display_name = display_name;

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    await db
      .collection("users")
      .updateOne({ _id: req.params.id }, { $set: update });

    // Log the action
    await logAction(req.session.userId, "edit_user", {
      targetUser: req.params.id,
      changes: update,
    });

    res.json({ success: true, update });
  } catch (err) {
    console.error("[Edit User Error]", err);
    res.status(500).json({ error: "Failed to edit user" });
  }
});

// Ban user (platform-wide) with optional timer
app.post("/api/users/:id/ban", requireAuth, requireStaff, async (req, res) => {
  try {
    const userId = req.params.id;
    const { reason, durationMinutes } = req.body;
    
    if (SUPER_ADMIN_IDS.includes(userId)) {
      return res.status(400).json({ error: "Cannot ban a super admin" });
    }

    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) return res.status(404).json({ error: "User not found" });

    // Protect admins from being banned by moderators
    if (req.session.role === "moderator" && (user.privileged || SUPER_ADMIN_IDS.includes(userId))) {
      return res.status(403).json({ error: "Moderators cannot ban admins" });
    }

    const newFlags = (user.flags || 0) | 4;
    await db.collection("users").updateOne({ _id: userId }, { $set: { flags: newFlags } });
    await db.collection("accounts").updateOne({ _id: userId }, { $set: { disabled: true } });
    await db.collection("sessions").deleteMany({ user_id: userId });

    if (durationMinutes && durationMinutes > 0) {
      const expiresAt = new Date(Date.now() + durationMinutes * 60000);
      await db.collection("panel_punishments").updateOne(
        { target_id: userId, type: "ban" },
        { 
          $set: { 
            expires_at: expiresAt,
            reason: reason,
            admin_id: req.session.userId
          } 
        },
        { upsert: true }
      );
    }

    await logAction(req.session.userId, "ban_user", { targetUser: userId, reason, durationMinutes });

    res.json({ success: true });
  } catch (err) {
    console.error("[Ban Error]", err);
    res.status(500).json({ error: "Failed to ban user" });
  }
});

// Unban user (platform-wide)
app.post("/api/users/:id/unban", requireAuth, requireStaff, async (req, res) => {
  try {
    const userId = req.params.id;
    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) return res.status(404).json({ error: "User not found" });

    const newFlags = (user.flags || 0) & ~4;
    await db.collection("users").updateOne({ _id: userId }, { $set: { flags: newFlags } });
    await db.collection("accounts").updateOne({ _id: userId }, { $set: { disabled: false } });
    await db.collection("panel_punishments").deleteOne({ target_id: userId, type: "ban" });

    await logAction(req.session.userId, "unban_user", { targetUser: userId });

    res.json({ success: true });
  } catch (err) {
    console.error("[Unban Error]", err);
    res.status(500).json({ error: "Failed to unban user" });
  }
});

// Suspend user
app.post("/api/users/:id/suspend", requireAuth, requireStaff, async (req, res) => {
  try {
    const userId = req.params.id;
    const { reason, durationMinutes } = req.body;

    if (SUPER_ADMIN_IDS.includes(userId)) {
      return res.status(400).json({ error: "Cannot suspend a super admin" });
    }

    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) return res.status(404).json({ error: "User not found" });

    if (req.session.role === "moderator" && (user.privileged || SUPER_ADMIN_IDS.includes(userId))) {
      return res.status(403).json({ error: "Moderators cannot suspend admins" });
    }

    const newFlags = (user.flags || 0) | 1;
    await db.collection("users").updateOne({ _id: userId }, { $set: { flags: newFlags } });
    await db.collection("sessions").deleteMany({ user_id: userId });

    if (durationMinutes && durationMinutes > 0) {
      const expiresAt = new Date(Date.now() + durationMinutes * 60000);
      await db.collection("panel_punishments").updateOne(
        { target_id: userId, type: "suspend" },
        { 
          $set: { 
            expires_at: expiresAt,
            reason: reason,
            admin_id: req.session.userId
          } 
        },
        { upsert: true }
      );
    }

    await logAction(req.session.userId, "suspend_user", { targetUser: userId, reason, durationMinutes });

    res.json({ success: true });
  } catch (err) {
    console.error("[Suspend Error]", err);
    res.status(500).json({ error: "Failed to suspend user" });
  }
});

// Unsuspend user
app.post("/api/users/:id/unsuspend", requireAuth, requireStaff, async (req, res) => {
  try {
    const userId = req.params.id;
    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) return res.status(404).json({ error: "User not found" });

    const newFlags = (user.flags || 0) & ~1;
    await db.collection("users").updateOne({ _id: userId }, { $set: { flags: newFlags } });
    await db.collection("panel_punishments").deleteOne({ target_id: userId, type: "suspend" });

    await logAction(req.session.userId, "unsuspend_user", { targetUser: userId });

    res.json({ success: true });
  } catch (err) {
    console.error("[Unsuspend Error]", err);
    res.status(500).json({ error: "Failed to unsuspend user" });
  }
});

// Delete user
app.delete("/api/users/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const userId = req.params.id;
    if (SUPER_ADMIN_IDS.includes(userId)) {
      return res.status(400).json({ error: "Cannot delete a super admin" });
    }

    // Set deleted flag
    const user = await db.collection("users").findOne({ _id: userId });
    if (!user) return res.status(404).json({ error: "User not found" });

    const newFlags = (user.flags || 0) | 2;
    await db.collection("users").updateOne(
      { _id: userId },
      {
        $set: {
          flags: newFlags,
          username: `Deleted User ${userId.slice(-4)}`,
          display_name: "Deleted User",
        },
        $unset: {
          avatar: "",
          profile: "",
          status: "",
          relations: "",
        },
      }
    );

    await db.collection("accounts").updateOne(
      { _id: userId },
      { $set: { disabled: true, deletion: new Date() } }
    );
    await db.collection("sessions").deleteMany({ user_id: userId });

    await logAction(req.session.userId, "delete_user", { targetUser: userId });

    res.json({ success: true });
  } catch (err) {
    console.error("[Delete User Error]", err);
    res.status(500).json({ error: "Failed to delete user" });
  }
});

// ==================== REPORTS ====================

app.get("/api/reports", requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 25, status = "" } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    let query = {};
    if (status) query.status = status;

    const [reports, total] = await Promise.all([
      db
        .collection("safety_reports")
        .find(query)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .toArray(),
      db.collection("safety_reports").countDocuments(query),
    ]);

    // Enrich reports with author and target information
    const allUserIds = new Set();
    reports.forEach((r) => {
      allUserIds.add(r.author_id);
      if (r.content?.id) allUserIds.add(r.content.id);
    });

    const users = await db
      .collection("users")
      .find({ _id: { $in: Array.from(allUserIds) } })
      .project({ username: 1, display_name: 1, avatar: 1 })
      .toArray();
    const userMap = {};
    users.forEach((u) => (userMap[u._id] = u));

    // Enrich server names if applicable
    const serverIds = reports
      .filter((r) => r.content?.type === "Server")
      .map((r) => r.content.id);
    const servers = serverIds.length > 0
      ? await db
          .collection("servers")
          .find({ _id: { $in: serverIds } })
          .project({ name: 1, icon: 1 })
          .toArray()
      : [];
    const serverMap = {};
    servers.forEach((s) => (serverMap[s._id] = s));

    const enriched = reports.map((r) => ({
      ...r,
      author: userMap[r.author_id] || { username: "Unknown" },
      target:
        r.content?.type === "User"
          ? userMap[r.content.id] || { username: "Unknown" }
          : r.content?.type === "Server"
            ? serverMap[r.content.id] || { name: "Unknown" }
            : null,
    }));

    res.json({ reports: enriched, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error("[Reports Error]", err);
    res.status(500).json({ error: "Failed to fetch reports" });
  }
});

app.get("/api/reports/:id", requireAuth, async (req, res) => {
  try {
    const report = await db
      .collection("safety_reports")
      .findOne({ _id: req.params.id });
    if (!report) return res.status(404).json({ error: "Report not found" });

    // Enrich with author, target, and snapshots
    const author = await db
      .collection("users")
      .findOne({ _id: report.author_id }, { projection: { username: 1, display_name: 1 } });

    let target = null;
    if (report.content?.type === "User") {
      target = await db
        .collection("users")
        .findOne({ _id: report.content.id }, { projection: { relations: 0 } });
    } else if (report.content?.type === "Server") {
      target = await db.collection("servers").findOne({ _id: report.content.id });
    } else if (report.content?.type === "Message") {
      target = await db.collection("messages").findOne({ _id: report.content.id });
    }

    const snapshot = await db
      .collection("safety_snapshots")
      .findOne({ _id: req.params.id });

    res.json({ report, author, target, snapshot });
  } catch (err) {
    console.error("[Report Detail Error]", err);
    res.status(500).json({ error: "Failed to fetch report" });
  }
});

// Resolve report
app.post("/api/reports/:id/resolve", requireAuth, async (req, res) => {
  try {
    await db.collection("safety_reports").updateOne(
      { _id: req.params.id },
      {
        $set: {
          status: "Resolved",
          closed_at: new Date().toISOString(),
          notes: req.body.notes || "",
        },
      }
    );

    await logAction(req.session.userId, "resolve_report", {
      reportId: req.params.id,
      notes: req.body.notes,
    });

    res.json({ success: true });
  } catch (err) {
    console.error("[Resolve Report Error]", err);
    res.status(500).json({ error: "Failed to resolve report" });
  }
});

// Reject report
app.post("/api/reports/:id/reject", requireAuth, async (req, res) => {
  try {
    await db.collection("safety_reports").updateOne(
      { _id: req.params.id },
      {
        $set: {
          status: "Rejected",
          rejection_reason: req.body.reason || "No reason provided",
          closed_at: new Date().toISOString(),
          notes: req.body.notes || "",
        },
      }
    );

    await logAction(req.session.userId, "reject_report", {
      reportId: req.params.id,
      reason: req.body.reason,
    });

    res.json({ success: true });
  } catch (err) {
    console.error("[Reject Report Error]", err);
    res.status(500).json({ error: "Failed to reject report" });
  }
});

// ==================== SERVERS ====================

app.get("/api/servers", requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 25, search = "" } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    let query = {};
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { _id: search },
      ];
    }

    const [servers, total] = await Promise.all([
      db
        .collection("servers")
        .find(query)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .toArray(),
      db.collection("servers").countDocuments(query),
    ]);

    // Get member counts
    const serverIds = servers.map((s) => s._id);
    const memberCounts = await db
      .collection("server_members")
      .aggregate([
        { $match: { "_id.server": { $in: serverIds } } },
        { $group: { _id: "$_id.server", count: { $sum: 1 } } },
      ])
      .toArray();
    const countMap = {};
    memberCounts.forEach((c) => (countMap[c._id] = c.count));

    const enriched = servers.map((s) => ({
      ...s,
      memberCount: countMap[s._id] || 0,
    }));

    res.json({ servers: enriched, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error("[Servers Error]", err);
    res.status(500).json({ error: "Failed to fetch servers" });
  }
});

app.get("/api/servers/:id", requireAuth, async (req, res) => {
  try {
    const server = await db
      .collection("servers")
      .findOne({ _id: req.params.id });
    if (!server) return res.status(404).json({ error: "Server not found" });

    const members = await db
      .collection("server_members")
      .find({ "_id.server": req.params.id })
      .toArray();

    // Enrich members with usernames
    const memberUserIds = members.map((m) => m._id.user);
    const usersForServer =
      memberUserIds.length > 0
        ? await db
            .collection("users")
            .find({ _id: { $in: memberUserIds } })
            .project({ username: 1, display_name: 1 })
            .toArray()
        : [];
    const userMap = {};
    usersForServer.forEach((u) => (userMap[u._id] = u.display_name || u.username));
    members.forEach((m) => {
      m.userName = userMap[m._id.user] || "Unknown User";
    });

    const channels = await db
      .collection("channels")
      .find({ server: req.params.id })
      .toArray();
    const bans = await db
      .collection("server_bans")
      .find({ "_id.server": req.params.id })
      .toArray();

    // Get owner info
    const owner = await db
      .collection("users")
      .findOne({ _id: server.owner }, { projection: { username: 1, display_name: 1 } });

    res.json({ server, members, channels, bans, owner });
  } catch (err) {
    console.error("[Server Detail Error]", err);
    res.status(500).json({ error: "Failed to fetch server" });
  }
});

// Edit server
app.patch("/api/servers/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { name, description, discoverable, nsfw, owner } = req.body;
    const update = {};

    if (name !== undefined) update.name = name;
    if (description !== undefined) update.description = description;
    if (discoverable !== undefined) update.discoverable = discoverable;
    if (nsfw !== undefined) update.nsfw = nsfw;
    if (owner !== undefined) update.owner = owner;

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    await db
      .collection("servers")
      .updateOne({ _id: req.params.id }, { $set: update });

    await logAction(req.session.userId, "edit_server", {
      serverId: req.params.id,
      changes: update,
    });

    res.json({ success: true, update });
  } catch (err) {
    console.error("[Edit Server Error]", err);
    res.status(500).json({ error: "Failed to edit server" });
  }
});

// Delete server
app.delete("/api/servers/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const serverId = req.params.id;

    // Delete all related data
    await Promise.all([
      db.collection("server_members").deleteMany({ "_id.server": serverId }),
      db.collection("server_bans").deleteMany({ "_id.server": serverId }),
      db.collection("channels").deleteMany({ server: serverId }),
      db.collection("servers").deleteOne({ _id: serverId }),
    ]);

    await logAction(req.session.userId, "delete_server", { serverId });

    res.json({ success: true });
  } catch (err) {
    console.error("[Delete Server Error]", err);
    res.status(500).json({ error: "Failed to delete server" });
  }
});

// ==================== BADGES ====================

// Get all badge definitions (Admin)
app.get("/api/badges", requireAuth, async (req, res) => {
  try {
    const badges = await db.collection("panel_badges").find().sort({ bit: 1 }).toArray();
    res.json({ badges });
  } catch (err) {
    console.error("[Get Badges Error]", err);
    res.status(500).json({ error: "Failed to fetch badge definitions" });
  }
});

// Public endpoint for web client
app.get("/api/badges/public", async (req, res) => {
  // Allow cross-origin requests just in case
  res.header("Access-Control-Allow-Origin", "*");
  try {
    const badges = await db.collection("panel_badges").find().sort({ bit: 1 }).toArray();
    // Only return data needed for rendering
    const publicBadges = badges.map(b => ({
      name: b.name,
      bit: b.bit,
      css_class: b.css_class,
      icon_name: b.icon_name,
      translations: b.translations || {},
      referral_threshold: b.referral_threshold ?? null,
    }));
    res.json({ badges: publicBadges });
  } catch (err) {
    console.error("[Get Public Badges Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// Create a new badge definition
app.post("/api/badges", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { name, bit, css_class, icon_name, translations, referral_threshold } = req.body;
    if (!name || bit === undefined) {
      return res.status(400).json({ error: "Name and bit value required" });
    }

    // Check if bit already exists
    const existing = await db.collection("panel_badges").findOne({ bit: parseInt(bit) });
    if (existing) {
      return res.status(400).json({ error: `Badge with bit ${bit} already exists (${existing.name})` });
    }

    let parsedThreshold = null;
    if (referral_threshold !== undefined && referral_threshold !== null && referral_threshold !== "") {
      const n = parseInt(referral_threshold);
      if (!Number.isFinite(n) || n < 1) {
        return res.status(400).json({ error: "referral_threshold must be a positive integer" });
      }
      const dup = await db.collection("panel_badges").findOne({ referral_threshold: n });
      if (dup) return res.status(400).json({ error: `Badge with threshold ${n} already exists (${dup.name})` });
      parsedThreshold = n;
    }

    const badge = {
      _id: crypto.randomUUID(),
      name,
      bit: parseInt(bit),
      css_class: css_class || "developer",
      icon_name: icon_name || null,
      translations: translations || {},
      referral_threshold: parsedThreshold,
      created_at: new Date(),
      created_by: req.session.userId,
    };

    await db.collection("panel_badges").insertOne(badge);
    await logAction(req.session.userId, "create_badge", badge);

    res.json({ success: true, badge });
  } catch (err) {
    console.error("[Create Badge Error]", err);
    res.status(500).json({ error: "Failed to create badge" });
  }
});

// Upload badge icon
app.post("/api/badges/upload", requireAuth, requireSuperAdmin, (req, res) => {
  upload.single('badge')(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    res.json({ success: true, filename: req.file.filename });
  });
});

// Edit a badge definition
app.patch("/api/badges/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { name, bit, css_class, icon_name, translations, referral_threshold } = req.body;
    const badge = await db.collection("panel_badges").findOne({ _id: req.params.id });
    if (!badge) return res.status(404).json({ error: "Badge not found" });

    const update = {};
    if (name !== undefined) update.name = name;
    if (bit !== undefined) {
      const newBit = parseInt(bit);
      // Check if bit already exists (and it's not the same badge)
      if (newBit !== badge.bit) {
        const existing = await db.collection("panel_badges").findOne({ bit: newBit });
        if (existing) {
          return res.status(400).json({ error: `Badge with bit ${newBit} already exists (${existing.name})` });
        }
      }
      update.bit = newBit;
    }
    if (css_class !== undefined) update.css_class = css_class;
    if (icon_name !== undefined) update.icon_name = icon_name;
    if (translations !== undefined) update.translations = translations;
    if (referral_threshold !== undefined) {
      if (referral_threshold === null || referral_threshold === "") {
        update.referral_threshold = null;
      } else {
        const n = parseInt(referral_threshold);
        if (!Number.isFinite(n) || n < 1) {
          return res.status(400).json({ error: "referral_threshold must be a positive integer" });
        }
        if (n !== badge.referral_threshold) {
          const dup = await db.collection("panel_badges").findOne({ referral_threshold: n, _id: { $ne: req.params.id } });
          if (dup) return res.status(400).json({ error: `Badge with threshold ${n} already exists (${dup.name})` });
        }
        update.referral_threshold = n;
      }
    }

    if (Object.keys(update).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    await db.collection("panel_badges").updateOne({ _id: req.params.id }, { $set: update });
    await logAction(req.session.userId, "edit_badge", { badgeId: req.params.id, changes: update });

    res.json({ success: true, update });
  } catch (err) {
    console.error("[Edit Badge Error]", err);
    res.status(500).json({ error: "Failed to edit badge" });
  }
});

// Delete a badge definition
app.delete("/api/badges/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const badge = await db.collection("panel_badges").findOne({ _id: req.params.id });
    if (!badge) return res.status(404).json({ error: "Badge not found" });

    await db.collection("panel_badges").deleteOne({ _id: req.params.id });
    await logAction(req.session.userId, "delete_badge", { badgeId: req.params.id, badgeName: badge.name });

    res.json({ success: true });
  } catch (err) {
    console.error("[Delete Badge Error]", err);
    res.status(500).json({ error: "Failed to delete badge" });
  }
});

// Set user badges
app.post("/api/users/:id/badges", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const { badges } = req.body;
    await db
      .collection("users")
      .updateOne({ _id: req.params.id }, { $set: { badges: parseInt(badges) } });

    await logAction(req.session.userId, "set_badges", {
      targetUser: req.params.id,
      badges: parseInt(badges),
    });

    res.json({ success: true });
  } catch (err) {
    console.error("[Badges Error]", err);
    res.status(500).json({ error: "Failed to set badges" });
  }
});

// ==================== REFERRALS ====================

// Verify a session token (Stoat upstream sessions collection) -> userId
async function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const sess = await db.collection("sessions").findOne({ token });
  return sess ? sess.user_id : null;
}

// Award the highest-tier referral milestone badge the user has earned.
// Tiered: only the single highest qualifying badge is set; lower-tier referral
// bits are cleared so the user appears to upgrade from one tier to the next.
async function awardReferralBadges(referrerId) {
  const count = await db.collection("panel_referrals").countDocuments({ referrer_id: referrerId });

  // All configured milestone tiers
  const allTiers = await db
    .collection("panel_badges")
    .find({ referral_threshold: { $exists: true, $ne: null } })
    .sort({ referral_threshold: 1 })
    .toArray();
  if (allTiers.length === 0) return { count, awarded: [], cleared: [] };

  const user = await db.collection("users").findOne({ _id: referrerId });
  if (!user) return { count, awarded: [], cleared: [] };
  const before = user.badges || 0;
  let after = before;

  // Clear all referral-tier bits first so we can set just the current top tier
  for (const t of allTiers) {
    after &= ~parseInt(t.bit);
  }

  // Pick the highest tier whose threshold <= count
  const earned = allTiers
    .filter((t) => t.referral_threshold <= count)
    .sort((a, b) => b.referral_threshold - a.referral_threshold)[0];

  const awarded = [];
  const cleared = [];
  if (earned) {
    after |= parseInt(earned.bit);
    awarded.push({ name: earned.name, bit: parseInt(earned.bit), threshold: earned.referral_threshold });
  }
  // Track which tier bits we actually removed (were on `before` but not on `after`)
  for (const t of allTiers) {
    const bit = parseInt(t.bit);
    if ((before & bit) !== 0 && (after & bit) === 0) {
      cleared.push({ name: t.name, bit, threshold: t.referral_threshold });
    }
  }

  if (after !== before) {
    await db.collection("users").updateOne({ _id: referrerId }, { $set: { badges: after } });
    await logAction("SYSTEM", "award_referral_badges", { user: referrerId, count, awarded, cleared });
  }
  return { count, awarded, cleared };
}

// Public: claim a referral (called by web client right after login)
// Body: { token, referrerId }
app.post("/api/referrals/public/claim", async (req, res) => {
  res.header("Access-Control-Allow-Origin", "*");
  try {
    const { token, referrerId } = req.body || {};
    if (!token || !referrerId) {
      return res.status(400).json({ error: "Missing token or referrerId" });
    }

    const referredId = await verifySessionToken(token);
    if (!referredId) return res.status(401).json({ error: "Invalid session" });
    if (referredId === referrerId) {
      return res.status(400).json({ error: "Cannot refer yourself" });
    }

    const referrer = await db.collection("users").findOne({ _id: referrerId });
    if (!referrer) return res.status(404).json({ error: "Referrer not found" });

    // Idempotent: only one referral per referred_id
    const existing = await db.collection("panel_referrals").findOne({ referred_id: referredId });
    if (existing) {
      return res.json({
        success: true,
        already_claimed: true,
        referrer_id: existing.referrer_id,
      });
    }

    await db.collection("panel_referrals").insertOne({
      _id: crypto.randomUUID(),
      referrer_id: referrerId,
      referred_id: referredId,
      created_at: new Date(),
    });

    const result = await awardReferralBadges(referrerId);
    await logAction("SYSTEM", "claim_referral", {
      referrer_id: referrerId,
      referred_id: referredId,
      ...result,
    });

    res.json({ success: true, ...result });
  } catch (err) {
    if (err && err.code === 11000) {
      // Duplicate key (race condition) - treat as already claimed
      return res.json({ success: true, already_claimed: true });
    }
    console.error("[Claim Referral Error]", err);
    res.status(500).json({ error: "Failed to claim referral" });
  }
});

// Public: get my referral info using a session token
// Body: { token }
app.post("/api/referrals/public/me", async (req, res) => {
  res.header("Access-Control-Allow-Origin", "*");
  try {
    const { token } = req.body || {};
    const userId = await verifySessionToken(token);
    if (!userId) return res.status(401).json({ error: "Invalid session" });

    const count = await db.collection("panel_referrals").countDocuments({ referrer_id: userId });
    const milestones = await db
      .collection("panel_badges")
      .find({ referral_threshold: { $exists: true, $ne: null } })
      .sort({ referral_threshold: 1 })
      .project({ name: 1, bit: 1, referral_threshold: 1, css_class: 1, icon_name: 1, translations: 1 })
      .toArray();

    res.json({
      user_id: userId,
      referral_code: userId, // referral code = ULID userId
      count,
      milestones,
    });
  } catch (err) {
    console.error("[Get Referral Me Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// Admin: list referrals (paginated)
app.get("/api/referrals", requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 50, referrer = "" } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const query = referrer ? { referrer_id: referrer } : {};
    const [referrals, total] = await Promise.all([
      db.collection("panel_referrals").find(query).sort({ created_at: -1 }).skip(skip).limit(parseInt(limit)).toArray(),
      db.collection("panel_referrals").countDocuments(query),
    ]);

    const userIds = new Set();
    referrals.forEach(r => { userIds.add(r.referrer_id); userIds.add(r.referred_id); });
    const users = userIds.size > 0
      ? await db.collection("users").find({ _id: { $in: Array.from(userIds) } }).project({ username: 1, display_name: 1 }).toArray()
      : [];
    const userMap = {};
    users.forEach(u => (userMap[u._id] = u));

    const enriched = referrals.map(r => ({
      ...r,
      referrer: userMap[r.referrer_id] || null,
      referred: userMap[r.referred_id] || null,
    }));
    res.json({ referrals: enriched, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (err) {
    console.error("[List Referrals Error]", err);
    res.status(500).json({ error: "Failed to list referrals" });
  }
});

// Admin: top referrers leaderboard
app.get("/api/referrals/leaderboard", requireAuth, async (req, res) => {
  try {
    const { limit = 25 } = req.query;
    const top = await db.collection("panel_referrals").aggregate([
      { $group: { _id: "$referrer_id", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: parseInt(limit) },
    ]).toArray();

    const userIds = top.map(t => t._id);
    const users = userIds.length > 0
      ? await db.collection("users").find({ _id: { $in: userIds } }).project({ username: 1, display_name: 1, badges: 1 }).toArray()
      : [];
    const userMap = {};
    users.forEach(u => (userMap[u._id] = u));

    res.json({
      leaderboard: top.map(t => ({
        user_id: t._id,
        count: t.count,
        user: userMap[t._id] || null,
      })),
    });
  } catch (err) {
    console.error("[Referral Leaderboard Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// Admin: re-evaluate a user's referral badges (manual trigger)
app.post("/api/referrals/recompute/:userId", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const result = await awardReferralBadges(req.params.userId);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("[Recompute Referral Badges Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// Admin: re-evaluate every referrer's badges (after threshold changes)
app.post("/api/referrals/recompute-all", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const referrers = await db.collection("panel_referrals").distinct("referrer_id");
    const results = [];
    for (const id of referrers) {
      const r = await awardReferralBadges(id);
      results.push({ user_id: id, ...r });
    }
    await logAction(req.session.userId, "recompute_all_referrals", { affected: results.length });
    res.json({ success: true, affected: results.length, results });
  } catch (err) {
    console.error("[Recompute All Referral Badges Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// Admin: clear `referral_threshold` from a badge (turn it back into a normal badge)
app.post("/api/badges/:id/clear-referral", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const badge = await db.collection("panel_badges").findOne({ _id: req.params.id });
    if (!badge) return res.status(404).json({ error: "Badge not found" });
    await db.collection("panel_badges").updateOne(
      { _id: req.params.id },
      { $unset: { referral_threshold: "" } }
    );
    await logAction(req.session.userId, "clear_referral_threshold", { badgeId: req.params.id, badgeName: badge.name });
    res.json({ success: true });
  } catch (err) {
    console.error("[Clear Referral Threshold Error]", err);
    res.status(500).json({ error: "Failed" });
  }
});

// ==================== AUDIT LOG ====================

async function logAction(adminId, action, details) {
  try {
    await db.collection("admin_audit_log").insertOne({
      _id: crypto.randomUUID(),
      admin_id: adminId,
      action,
      details,
      timestamp: new Date(),
    });
  } catch (err) {
    console.error("[Audit Log Error]", err);
  }
}

app.get("/api/audit-log", requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 50 } = req.query;
    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [logs, total] = await Promise.all([
      db
        .collection("admin_audit_log")
        .find()
        .sort({ timestamp: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .toArray(),
      db.collection("admin_audit_log").countDocuments(),
    ]);

    // Enrich with admin usernames
    const adminIds = [...new Set(logs.map((l) => l.admin_id))];
    const admins = await db
      .collection("users")
      .find({ _id: { $in: adminIds } })
      .project({ username: 1 })
      .toArray();
    const adminMap = {};
    admins.forEach((a) => (adminMap[a._id] = a.username));

    const enriched = logs.map((l) => ({
      ...l,
      adminUsername: adminMap[l.admin_id] || "Unknown",
    }));

    res.json({ logs: enriched, total });
  } catch (err) {
    console.error("[Audit Log Error]", err);
    res.status(500).json({ error: "Failed to fetch audit log" });
  }
});

// ==================== MESSAGES (for context in reports) ====================

app.get("/api/messages/:id", requireAuth, async (req, res) => {
  try {
    const message = await db
      .collection("messages")
      .findOne({ _id: req.params.id });
    if (!message) return res.status(404).json({ error: "Message not found" });

    const author = message.author
      ? await db
          .collection("users")
          .findOne({ _id: message.author }, { projection: { username: 1, display_name: 1 } })
      : null;

    res.json({ message, author });
  } catch (err) {
    console.error("[Message Error]", err);
    res.status(500).json({ error: "Failed to fetch message" });
  }
});

// Delete message
app.delete("/api/messages/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    await db.collection("messages").deleteOne({ _id: req.params.id });

    await logAction(req.session.userId, "delete_message", {
      messageId: req.params.id,
    });

    res.json({ success: true });
  } catch (err) {
    console.error("[Delete Message Error]", err);
    res.status(500).json({ error: "Failed to delete message" });
  }
});

// ==================== SESSIONS ====================

app.get("/api/sessions", requireAuth, async (req, res) => {
  try {
    const { userId } = req.query;
    const query = userId ? { user_id: userId } : {};
    const sessions = await db.collection("sessions").find(query).toArray();
    res.json({ sessions });
  } catch (err) {
    console.error("[Sessions Error]", err);
    res.status(500).json({ error: "Failed to fetch sessions" });
  }
});

// Revoke all sessions for a user
app.delete("/api/sessions/:userId", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    await db.collection("sessions").deleteMany({ user_id: req.params.userId });

    await logAction(req.session.userId, "revoke_sessions", {
      targetUser: req.params.userId,
    });

    res.json({ success: true });
  } catch (err) {
    console.error("[Revoke Sessions Error]", err);
    res.status(500).json({ error: "Failed to revoke sessions" });
  }
});

// ==================== INVITES ====================

app.get("/api/invites", requireAuth, async (req, res) => {
  try {
    const invites = await db
      .collection("channel_invites")
      .find()
      .sort({ _id: -1 })
      .limit(100)
      .toArray();
    res.json({ invites });
  } catch (err) {
    console.error("[Invites Error]", err);
    res.status(500).json({ error: "Failed to fetch invites" });
  }
});

// ==================== SYSTEM / SERVER LOGS ====================

function dockerRequest(path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: '/var/run/docker.sock',
      path,
      method
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, data }));
    });
    req.on('error', reject);
    req.end();
  });
}

// Get all containers status
app.get("/api/system/containers", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const response = await dockerRequest('/containers/json?all=1');
    if (response.statusCode === 200) {
      const allContainers = JSON.parse(response.data);
      // Filter for stoat project containers
      const containers = allContainers.map(c => ({
        id: c.Id.substring(0, 12),
        name: c.Names[0].startsWith('/') ? c.Names[0].substring(1) : c.Names[0],
        image: c.Image,
        state: c.State,
        status: c.Status
      })).filter(c => c.name.includes("stoat") || c.name.includes("admin"));
      res.json({ success: true, containers });
    } else {
      res.status(500).json({ error: "Failed to fetch containers", code: response.statusCode });
    }
  } catch (err) {
    console.error("[Docker Error]", err);
    res.status(500).json({ error: "Docker socket unreachable" });
  }
});

// Get container logs
app.get("/api/system/logs/:id", requireAuth, requireSuperAdmin, async (req, res) => {
  try {
    const response = await dockerRequest(`/containers/${req.params.id}/logs?stdout=true&stderr=true&tail=100`);
    if (response.statusCode === 200) {
      // Docker attaches an 8-byte header to log lines when using the API without tty.
      // We will blindly convert bytes to string and clean up messy characters.
      const raw = Buffer.from(response.data, 'binary').toString('utf8');
      const cleanLine = log => log.replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, '');
      const logs = raw.split('\n').map(cleanLine).filter(Boolean);
      res.json({ success: true, logs });
    } else {
      res.status(500).json({ error: "Failed to fetch logs", code: response.statusCode });
    }
  } catch (err) {
    console.error("[Docker Error]", err);
    res.status(500).json({ error: "Docker socket unreachable" });
  }
});

// ==================== SERVE FRONTEND ====================

app.use("/assets", express.static(path.join(__dirname, "public", "assets")));

app.get("*", (req, res) => {
  // For API routes that weren't matched
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "Not found" });
  }
  res.sendFile(path.join(__dirname, "public", "index.html"));
});



// ==================== DAEMON: PUNISHMENT CHECKER ====================

setInterval(async () => {
  if (!db) return;
  try {
    const now = new Date();
    const expired = await db.collection("panel_punishments").find({ expires_at: { $lte: now } }).toArray();
    
    for (const punishment of expired) {
      const user = await db.collection("users").findOne({ _id: punishment.target_id });
      if (user) {
        let newFlags = user.flags || 0;
        if (punishment.type === "ban") {
          newFlags &= ~4;
          await db.collection("accounts").updateOne({ _id: punishment.target_id }, { $set: { disabled: false } });
        } else if (punishment.type === "suspend") {
          newFlags &= ~1;
        }
        await db.collection("users").updateOne({ _id: punishment.target_id }, { $set: { flags: newFlags } });
        await logAction("SYSTEM", `auto_un${punishment.type}`, { targetUser: punishment.target_id });
      }
      await db.collection("panel_punishments").deleteOne({ _id: punishment._id });
    }
  } catch (err) {
    console.error("[Punishment Daemon Error]", err);
  }
}, 60 * 1000); // Check every minute

// ==================== START ====================

connectDB().then(() => {
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Admin Panel] Running on port ${PORT}`);
    console.log(`[Admin Panel] Super Admins: ${SUPER_ADMIN_IDS.join(", ")}`);
  });
});
