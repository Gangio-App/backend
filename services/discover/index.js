require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://database:27017/revolt';
const PORT = process.env.PORT || 3000;

mongoose
  .connect(MONGODB_URI)
  .then(() => console.log('Connected to MongoDB'))
  .catch((err) => console.error('MongoDB connection error:', err));

// We intentionally use mongoose's connection.db to query the existing Revolt/Stoat collections
// without defining full mongoose models for every collection.
function db() {
  return mongoose.connection.db;
}

// GET /servers?query=...
// Response: {
//   servers: Array<{ name, description?, memberCount?, iconUrl?, inviteCode }>,
//   page: number,
//   limit: number,
//   total: number
// }
app.get('/servers', async (req, res) => {
  try {
    const q = typeof req.query.query === 'string' ? req.query.query.trim() : '';

    // Search by name + description
    const filter = {};
    if (q) {
      const rx = { $regex: escapeRegex(q), $options: 'i' };
      filter.$or = [{ name: rx }, { description: rx }];
    }

    // Only show servers that you explicitly mark as discoverable.
    // If you don't have such a field yet, set DISCOVER_ALLOW_ALL=true to show everything.
    const allowAll = String(process.env.DISCOVER_ALLOW_ALL || '').toLowerCase() === 'true';
    if (!allowAll) {
      // Be tolerant of older/incorrect DB representations.
      // Some deployments may store booleans as strings/numbers.
      filter.discoverable = { $in: [true, 'true', 1] };
    }

    const serversCol = db().collection('servers');
    const invitesCol = db().collection('invites');
    const membersCol = db().collection('server_members');

    const limit = clampInt(req.query.limit, 1, 50, 25);
    const page = clampInt(req.query.page, 1, 10_000, 1);
    const skip = (page - 1) * limit;

    const total = await serversCol.countDocuments(filter);

    const serverDocs = await serversCol
      .find(filter, {
        projection: {
          _id: 1,
          name: 1,
          description: 1,
          icon: 1,
          banner: 1,
          flags: 1,
          discoverable: 1,
        },
      })
      .skip(skip)
      .limit(limit)
      .toArray();

    const serverIds = serverDocs.map((s) => String(s._id));

    // Batch fetch invites for these servers
    const inviteDocs = await invitesCol
      .find(
        { server: { $in: serverIds } },
        { projection: { _id: 1, server: 1 } },
      )
      .toArray();

    const inviteByServer = new Map();
    for (const inv of inviteDocs) {
      if (!inv?.server || !inv?._id) continue;
      // Prefer the first invite found; you can later implement priority/featured
      if (!inviteByServer.has(String(inv.server))) {
        inviteByServer.set(String(inv.server), String(inv._id));
      }
    }

    // Batch compute member counts from server_members
    // server_members._id = { server: <id>, user: <id> }
    const memberCounts = await membersCol
      .aggregate([
        { $match: { '_id.server': { $in: serverIds } } },
        { $group: { _id: '$_id.server', count: { $sum: 1 } } },
      ])
      .toArray();

    const membersByServer = new Map();
    for (const row of memberCounts) {
      if (!row?._id) continue;
      membersByServer.set(String(row._id), Number(row.count) || 0);
    }

    const servers = [];
    for (const s of serverDocs) {
      const serverId = String(s._id);
      const inviteCode = inviteByServer.get(serverId);
      servers.push({
        name: String(s.name || ''),
        description: s.description ? String(s.description) : undefined,
        memberCount: membersByServer.get(serverId) ?? 0,
        icon: extractFileId(s.icon),
        banner: extractFileId(s.banner),
        flags: typeof s.flags === 'number' ? s.flags : undefined,
        inviteCode: inviteCode || undefined,
      });
    }

    res.json({ servers, page, limit, total });
  } catch (e) {
    console.error('discover /servers error:', e);
    res.status(500).json({ error: 'Internal error' });
  }
});

app.get('/bots', async (req, res) => {
  try {
    const q = typeof req.query.query === 'string' ? req.query.query.trim() : '';

    const filter = {};
    const allowAll = String(process.env.DISCOVER_ALLOW_ALL || '').toLowerCase() === 'true';
    if (!allowAll) {
      // Be tolerant of older/incorrect DB representations.
      filter.discoverable = { $in: [true, 'true', 1] };
    }

    if (req.query.id !== undefined) {
      if (typeof req.query.id !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(req.query.id)) return res.sendStatus(400);
      filter._id = req.query.id;
    }
    const botsCol = db().collection('bots');
    const usersCol = db().collection('users');

    const limit = clampInt(req.query.limit, 1, 50, 25);
    const page = clampInt(req.query.page, 1, 10_000, 1);
    const skip = (page - 1) * limit;

    const total = await botsCol.countDocuments(filter);

    const botDocs = await botsCol
      .find(filter, {
        projection: {
          _id: 1,
          public: 1,
          flags: 1,
          discoverable: 1,
        },
      })
      .skip(skip)
      .limit(limit)
      .toArray();

    const botIds = botDocs.map((b) => String(b._id));

    const userDocs = await usersCol
      .find(
        { _id: { $in: botIds } },
        {
          projection: {
            _id: 1,
            username: 1,
            display_name: 1,
            avatar: 1,
            profile: 1,
          },
        },
      )
      .toArray();

    const userById = new Map();
    for (const u of userDocs) {
      userById.set(String(u._id), u);
    }

    const counts = await db().collection('server_members').aggregate([
      { $match: { '_id.user': { $in: botIds } } },
      { $group: { _id: '$_id.user', count: { $sum: 1 } } },
    ]).toArray();
    const countsByBot = new Map(counts.map(row => [row._id, row.count]));
    const bots = [];
    for (const b of botDocs) {
      const id = String(b._id);
      const u = userById.get(id);

      const username = u?.display_name || u?.username || id;
      const description = u?.profile?.content;
      const avatar = extractFileId(u?.avatar);

      bots.push({
        serverCount: countsByBot.get(id) ?? 0,
        id,
        username: username ? String(username) : id,
        description: description ? String(description) : undefined,
        avatar,
        public: typeof b.public === 'boolean' ? b.public : undefined,
        flags: typeof b.flags === 'number' ? b.flags : undefined,
      });
    }

    const filtered = q
      ? bots.filter((b) => {
          const needle = q.toLowerCase();
          return (
            String(b.username || '').toLowerCase().includes(needle) ||
            String(b.description || '').toLowerCase().includes(needle)
          );
        })
      : bots;

    res.json({ bots: filtered, page, limit, total });
  } catch (e) {
    console.error('discover /bots error:', e);
    res.status(500).json({ error: 'Internal error' });
  }
});

app.listen(PORT, () => console.log(`Discover microservice running on port ${PORT}`));

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clampInt(value, min, max, fallback) {
  const n = typeof value === 'string' ? parseInt(value, 10) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function extractFileId(value) {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && typeof value._id === 'string') return value._id;
  if (typeof value === 'object' && typeof value.id === 'string') return value.id;
  return undefined;
}
