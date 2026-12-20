// Register inside social.js after auth, col and big are defined.
const crypto = require("node:crypto");
module.exports = function registerThreads(app, { auth, col, big, publishEvent, canManage, MANAGE_SERVER }) {
  function route(path, handler) {
    app.post(path, (req, res, next) => handler(req, res).catch(next));
  }

  function allowedChannel(user, server, channel, member, writing = false) {
    if (!channel || channel.server !== server._id) return false;
    if (server.owner === user) return true;
    if (!member || (writing && member.timeout && new Date(member.timeout) > new Date())) return false;
    let bits = big(server.default_permissions);
    const apply = rule => { bits = (bits | big(rule?.a)) & ~big(rule?.d); };
    const roles = (member.roles || []).filter(r => server.roles?.[r])
      .sort((a,b) => server.roles[b].rank - server.roles[a].rank);
    for (const r of roles) apply(server.roles[r].permissions);
    apply(channel.default_permissions);
    for (const r of roles) apply(channel.role_permissions?.[r]);
    return !!(bits & (1n << 20n)) && (!writing || !!(bits & P_SEND));
  }

  async function allowed(user, server, ref, writing) {
    const channel = typeof ref === "string" ? await col("channels").findOne({ _id: ref }) : ref;
    const member = await col("server_members").findOne({ "_id.server": server._id, "_id.user": user });
    return allowedChannel(user, server, channel, member, writing);
  }
  // ---------- threads ----------
  // A thread hangs off a text channel and carries "gangio:thread|<parent>|<creator>|<flags>"
  // in its description so every client can tell threads apart without asking us.
  // Flags: c = closed, l = locked, p = private.
  //   public thread  = a real TextChannel kept out of the categories (everyone who sees the parent sees it)
  //   private thread = a Group channel whose recipients are its members; moderators can join from the list
  // Thread membership (public threads) lives in thread_members { _id: "<thread>:<user>", thread, user, in, at }.
  // Posting joins (the client calls join on send) and so does starting the thread; leaving writes in: false.
  // Per-role thread permissions live in thread_settings { _id: server, roles: { <role>|"default": { create, private, manage } } }.
  // Approach after micup (AGPL Fluxer fork) threads: CREATE_PUBLIC_THREADS / CREATE_PRIVATE_THREADS / MANAGE_THREADS,
  // private threads visible to members and thread moderators only, join / leave / add people.
  const P_MANAGE_CHANNEL = 1n << 0n;
  const P_MANAGE_MESSAGES = 1n << 23n;
  const P_SEND = 1n << 22n;
  // what members of a locked private thread keep: view, read history, react
  const P_GROUP_LOCKED = (1n << 20n) | (1n << 21n) | (1n << 29n);
  const THREAD = /^gangio:thread\|([0-9A-Z]{26})\|([0-9A-Z]{26})\|([a-z]*)$/;
  const PRIVATE_MAX = 100;
  const { Long } = require("mongodb");
  const T_ULID = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const newUlid = () => {
    let t = Date.now(), time = "";
    for (let i = 0; i < 10; i++) { time = T_ULID[t % 32] + time; t = Math.floor(t / 32); }
    let rand = "";
    for (const b of crypto.randomBytes(16)) rand += T_ULID[b % 32];
    return time + rand;
  };
  const threadDesc = (parent, creator, flags) => `gangio:thread|${parent}|${creator}|${flags}`;
  const ROLE_ID = /^[0-9A-Z]{26}$/;

  // What a role (or @everyone, "default") may do with threads unless the server says otherwise
  function threadRoleDefaults(server, role) {
    const perms = role === "default" ? big(server.default_permissions) : big(server.roles?.[role]?.permissions?.a);
    const mod = (perms & (P_MANAGE_CHANNEL | P_MANAGE_MESSAGES)) !== 0n;
    return role === "default" ? { create: true, private: true, manage: mod } : { create: mod, private: mod, manage: mod };
  }

  // { create, private, manage } for a user in a server, or null if they aren't in it
  async function threadPerms(user, server) {
    const all = { create: true, private: true, manage: true };
    if (server.owner === user) return all;
    const member = await col("server_members").findOne({ "_id.server": server._id, "_id.user": user });
    if (!member) return null;
    let perms = big(server.default_permissions);
    for (const r of member.roles || []) perms |= big(server.roles?.[r]?.permissions?.a);
    if ((perms & MANAGE_SERVER) !== 0n) return all;
    const settings = (await col("thread_settings").findOne({ _id: server._id }))?.roles || {};
    const out = { create: false, private: false, manage: false };
    for (const r of ["default", ...(member.roles || [])]) {
      const v = { ...threadRoleDefaults(server, r), ...(settings[r] || {}) };
      out.create ||= !!v.create;
      out.private ||= !!v.private;
      out.manage ||= !!v.manage;
    }
    if (member.timeout && new Date(member.timeout) > new Date()) out.create = out.private = false;
    return out;
  }

  async function serverChannelsEvent(serverId) {
    const srv = await col("servers").findOne({ _id: serverId }, { projection: { channels: 1 } });
    if (srv) await publishEvent(serverId, { type: "ServerUpdate", id: serverId, data: { channels: srv.channels }, clear: [] }).catch(() => {});
  }

  // Per-channel settings. Read only through the same authenticated channel checks as threads.
  route("/api/social/public/thread/options", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const ch = await col("channels").findOne({ _id: String(req.body.channel || ""), channel_type: "TextChannel" });
    const server = ch?.server && await col("servers").findOne({ _id: ch.server });
    if (!server || !await allowed(user, server, ch)) return res.sendStatus(403);
    const options = req.body.options;
    if (options !== undefined) {
      if (!await canManage(user, server)) return res.sendStatus(403);
      if (!Array.isArray(options?.tags) || options.tags.length > 20 ||
          options.tags.some(tag => typeof tag !== "string" || !/^[\p{L}\p{N}_-]{1,24}$/u.test(tag)) ||
          ![0,24,72,168].includes(options.archiveHours) || typeof options.hideDownloads !== "boolean")
        return res.status(400).json({error:"Invalid channel options"});
      await col("thread_options").updateOne({_id:ch._id}, {$set:{
        server:server._id, tags:[...new Set(options.tags)], archiveHours:options.archiveHours,
        hideDownloads:options.hideDownloads, updated:new Date()
      }}, {upsert:true});
    }
    const saved = await col("thread_options").findOne({_id:ch._id});
    res.set("cache-control","no-store").json({tags:saved?.tags || [], archiveHours:saved?.archiveHours || 0, hideDownloads:!!saved?.hideDownloads});
  });

  route("/api/social/public/thread/suppress", async (req,res) => {
    const user = await auth(req,res); if (!user) return;
    const ch = await col("channels").findOne({_id:String(req.body.channel || ""), channel_type:"TextChannel"});
    const server = ch?.server && await col("servers").findOne({_id:ch.server});
    if (!server || !await allowed(user, server, ch, true)) return res.sendStatus(403);
    const id = String(req.body.message || "");
    const result = await col("messages").updateOne({_id:id,channel:ch._id,author:user,"embeds.0":{$exists:true}},{$set:{embeds:[]}});
    if (!result.modifiedCount) return res.sendStatus(404);
    await publishEvent(ch._id,{type:"MessageUpdate",id,channel:ch._id,data:{embeds:[]},clear:[]});
    res.json({ok:true});
  });

  // Only opt-in parents are scanned. A simultaneous reply or moderator change cancels the close.
  let archiving = false;
  async function archiveIdle() {
    if (archiving) return;
    archiving = true;
    try {
      for await (const option of col("thread_options").find({archiveHours:{$gt:0}})) {
        const deadline = Date.now() - option.archiveHours * 3600000;
        for await (const record of col("threads").find({parent:option._id,server:option.server,at:{$lte:new Date(deadline)}})) {
          if (record.reopenedAt > new Date(deadline)) continue;
          const ch = await col("channels").findOne({_id:record._id});
          const m = ch && THREAD.exec(ch.description || "");
          if (!m || m[1] !== record.parent || m[2] !== record.creator || m[3].includes("c") ||
              (record.private ? ch.channel_type !== "Group" : ch.server !== record.server)) continue;
          const last = ch.last_message_id;
          if (last) {
            if (!ROLE_ID.test(last)) continue;
            const time = [...last.slice(0,10)].reduce((acc,c) => acc*32 + T_ULID.indexOf(c),0);
            if (time > deadline) continue;
          }
          const description = threadDesc(record.parent,record.creator,[...m[3]+"c"].sort().join(""));
          const result = await col("channels").updateOne({_id:record._id,description:ch.description,last_message_id:last ?? null},{$set:{description}});
          if (result.modifiedCount) await publishEvent(record.private ? ch._id : record.server,
            {type:"ChannelUpdate",id:ch._id,data:{description},clear:[]});
        }
      }
    } finally { archiving = false; }
  }
  setInterval(() => archiveIdle().catch(e => console.error("Thread archive failed",e.message)), 300000).unref();

  // Thread (public or private) with its parent, creator, flags and server
  async function loadThread(id) {
    const ch = await col("channels").findOne({ _id: String(id || ""), channel_type: { $in: ["TextChannel", "Group"] } });
    const m = ch && THREAD.exec(ch.description || "");
    if (!m) return null;
    const isPrivate = ch.channel_type === "Group";
    const record = await col("threads").findOne({ _id: ch._id });
    if (!record || record.creator !== m[2] || record.parent !== m[1] ||
        !!record.private !== isPrivate || (!isPrivate && ch.server !== record.server)) return null;
    const serverId = record.server;
    return { ch, parent: m[1], creator: m[2], flags: m[3], private: isPrivate, serverId };
  }

  // The thread plus who's asking: their thread perms and whether they're in it
  async function threadCtx(req, res) {
    const user = await auth(req, res); if (!user) return null;
    const t = await loadThread(req.body?.id);
    if (!t) { res.status(404).json({ error: "Thread not found" }); return null; }
    const server = t.serverId ? await col("servers").findOne({ _id: t.serverId }) : null;
    const tp = server ? await threadPerms(user, server) : null;
    if (!tp) { res.status(403).json({ error: "No access" }); return null; }
    const isRecipient = t.private && (t.ch.recipients || []).includes(user);
    if (t.private && !isRecipient && !tp.manage) { res.status(404).json({ error: "Thread not found" }); return null; }
    if (!t.private && !(await allowed(user, server, t.parent))) { res.status(403).json({ error: "No access" }); return null; }
    return { user, t, server, tp, mod: tp.manage, isRecipient };
  }

  // Event payload for a channel document (Longs to numbers)
  function channelEvent(channel) {
    const evt = { ...channel };
    if (evt.default_permissions) evt.default_permissions = { a: Number(evt.default_permissions.a || 0), d: Number(evt.default_permissions.d || 0) };
    if (evt.role_permissions) {
      evt.role_permissions = { ...evt.role_permissions };
      for (const [k, v] of Object.entries(evt.role_permissions)) evt.role_permissions[k] = { a: Number(v.a || 0), d: Number(v.d || 0) };
    }
    if (evt.permissions != null) evt.permissions = Number(evt.permissions);
    return { type: "ChannelCreate", ...evt };
  }

  // Who's in a public thread: explicit joins, plus the starter and anyone who posted, minus those who left
  async function publicMembers(t) {
    const [rows, authors] = await Promise.all([
      col("thread_members").find({ thread: t.ch._id }).toArray(),
      col("messages").distinct("author", { channel: t.ch._id }),
    ]);
    const state = new Map(rows.map((r) => [r.user, r.in]));
    const set = new Set();
    for (const u of [t.creator, ...authors]) if (state.get(u) !== false) set.add(u);
    for (const r of rows) if (r.in) set.add(r.user);
    return [...set];
  }

  async function setMember(thread, user, isIn) {
    await col("thread_members").updateOne(
      { _id: `${thread}:${user}` },
      { $set: { thread, user, in: isIn, at: new Date() } },
      { upsert: true },
    );
  }

  // Add people to a private thread: recipients, ChannelGroupJoin for those already in, ChannelCreate for the newcomers
  async function addRecipients(t, users) {
    const fresh = users.filter((u) => !(t.ch.recipients || []).includes(u));
    if (!fresh.length) return [];
    if ((t.ch.recipients || []).length + fresh.length > PRIVATE_MAX) throw Object.assign(new Error(`A private thread holds up to ${PRIVATE_MAX} people`), { status: 400 });
    await col("channels").updateOne({ _id: t.ch._id }, { $addToSet: { recipients: { $each: fresh } } });
    const ch = await col("channels").findOne({ _id: t.ch._id });
    for (const u of fresh) {
      await publishEvent(t.ch._id, { type: "ChannelGroupJoin", id: t.ch._id, user: u }).catch(() => {});
      await publishEvent(u, channelEvent(ch)).catch(() => {});
    }
    t.ch = ch;
    return fresh;
  }

  async function removeRecipient(t, user) {
    const rest = (t.ch.recipients || []).filter((u) => u !== user);
    const set = { recipients: rest };
    // hand the thread to someone still in it so its owner is always a member
    if (t.ch.owner === user && rest.length) set.owner = rest[0];
    await col("channels").updateOne({ _id: t.ch._id }, { $set: set });
    await publishEvent(t.ch._id, { type: "ChannelGroupLeave", id: t.ch._id, user }).catch(() => {});
    if (set.owner) await publishEvent(t.ch._id, { type: "ChannelUpdate", id: t.ch._id, data: { owner: set.owner }, clear: [] }).catch(() => {});
    await publishEvent(user, { type: "ChannelDelete", id: t.ch._id }).catch(() => {});
  }

  // Server members among the given ids
  async function serverMembersAmong(serverId, ids) {
    const rows = await col("server_members").find({ "_id.server": serverId, "_id.user": { $in: ids } }, { projection: { _id: 1 } }).toArray();
    return rows.map((r) => r._id.user);
  }

  route("/api/social/public/thread/perms", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const server = await col("servers").findOne({ _id: String(req.body?.server || "") });
    const tp = server ? await threadPerms(user, server) : null;
    if (!tp) return res.status(403).json({ error: "No access" });
    res.set("cache-control", "no-store").json(tp);
  });

  route("/api/social/public/thread/settings", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const server = await col("servers").findOne({ _id: String(req.body?.server || "") });
    if (!server || !(await canManage(user, server))) return res.status(403).json({ error: "You need Manage Server for this" });
    const saved = (await col("thread_settings").findOne({ _id: server._id }))?.roles || {};
    const roles = {};
    for (const r of ["default", ...Object.keys(server.roles || {})]) roles[r] = { ...threadRoleDefaults(server, r), ...(saved[r] || {}) };
    res.set("cache-control", "no-store").json({ roles });
  });

  route("/api/social/public/thread/settings/save", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const server = await col("servers").findOne({ _id: String(req.body?.server || "") });
    if (!server || !(await canManage(user, server))) return res.status(403).json({ error: "You need Manage Server for this" });
    const input = req.body?.roles && typeof req.body.roles === "object" ? req.body.roles : {};
    const roles = {};
    for (const [r, v] of Object.entries(input)) {
      if (r !== "default" && !(ROLE_ID.test(r) && server.roles?.[r])) continue;
      if (!v || typeof v !== "object") continue;
      roles[r] = { create: !!v.create, private: !!v.private, manage: !!v.manage };
    }
    await col("thread_settings").updateOne({ _id: server._id }, { $set: { roles, by: user, at: new Date() } }, { upsert: true });
    res.json({ ok: true });
  });

  route("/api/social/public/thread/create", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const name = String(req.body?.name || "").replace(/\s+/g, " ").trim().slice(0, 100);
    if (!name) return res.status(400).json({ error: "Give the thread a name" });
    const isPrivate = req.body?.private === true;
    const parent = await col("channels").findOne({ _id: String(req.body?.parent || ""), channel_type: "TextChannel" });
    if (!parent?.server) return res.status(404).json({ error: "Channel not found" });
    if (THREAD.test(parent.description || "")) return res.status(400).json({ error: "Threads can't have threads" });
    const server = await col("servers").findOne({ _id: parent.server });
    const tp = server ? await threadPerms(user, server) : null;
    if (!tp) return res.status(403).json({ error: "No access" });
    if (!(await allowed(user, server, parent, true))) return res.status(403).json({ error: "No access" });
    if (isPrivate ? !tp.private : !tp.create)
      return res.status(403).json({ error: isPrivate ? "You can't start private threads here" : "You can't start threads here" });
    const recent = await col("threads").countDocuments({ creator: user, at: { $gt: new Date(Date.now() - 3600e3) } });
    if (recent >= 10) return res.status(429).json({ error: "You're making threads too fast, try again later" });
    const open = await col("threads").countDocuments({ server: parent.server });
    if (open >= 500) return res.status(400).json({ error: "This server has too many threads" });

    let channel;
    if (isPrivate) {
      const invite = Array.isArray(req.body?.members) ? req.body.members.filter((x) => typeof x === "string" && x !== user).slice(0, 20) : [];
      const members = await serverMembersAmong(parent.server, invite);
      channel = {
        _id: newUlid(), channel_type: "Group", name, owner: user,
        description: threadDesc(parent._id, user, "p"),
        recipients: [user, ...members],
        ...(parent.nsfw ? { nsfw: true } : {}),
      };
      await col("channels").insertOne(channel);
      await col("threads").insertOne({ _id: channel._id, parent: parent._id, server: parent.server, creator: user, private: true, at: new Date() });
      for (const u of channel.recipients) await publishEvent(u, channelEvent(channel)).catch(() => {});
    } else {
      channel = {
        _id: newUlid(), channel_type: "TextChannel", server: parent.server, name,
        description: threadDesc(parent._id, user, ""),
        role_permissions: parent.role_permissions || {},
        ...(parent.default_permissions ? { default_permissions: parent.default_permissions } : {}),
        ...(parent.nsfw ? { nsfw: true } : {}),
      };
      await col("channels").insertOne(channel);
      await col("servers").updateOne({ _id: parent.server }, { $push: { channels: channel._id } });
      await col("threads").insertOne({ _id: channel._id, parent: parent._id, server: parent.server, creator: user, at: new Date() });
      await setMember(channel._id, user, true);
      await publishEvent(parent.server, channelEvent(channel)).catch(() => {});
      await serverChannelsEvent(parent.server);
    }
    res.json({ id: channel._id });
  });

  route("/api/social/public/thread/update", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, mod } = c;
    const own = t.creator === user;
    const b = req.body || {};
    let flags = t.flags;
    const set = {};
    const unset = {};
    const data = {};
    const clear = [];
    if (typeof b.name === "string") {
      if (!own && !mod) return res.status(403).json({ error: "Only the starter or a moderator can rename it" });
      const name = b.name.replace(/\s+/g, " ").trim().slice(0, 100);
      if (!name) return res.status(400).json({ error: "Give the thread a name" });
      set.name = data.name = name;
    }
    if (typeof b.closed === "boolean") {
      if (!own && !mod) return res.status(403).json({ error: "Only the starter or a moderator can close it" });
      flags = flags.replace("c", "") + (b.closed ? "c" : "");
    }
    if (typeof b.locked === "boolean") {
      if (!mod) return res.status(403).json({ error: "Only moderators can lock threads" });
      flags = flags.replace("l", "") + (b.locked ? "l" : "");
      if (t.private) {
        if (b.locked) { set.permissions = Long.fromString(P_GROUP_LOCKED.toString()); data.permissions = Number(P_GROUP_LOCKED); }
        else { unset.permissions = ""; clear.push("Permissions"); }
      } else {
        const parent = await col("channels").findOne({ _id: t.parent }, { projection: { default_permissions: 1 } });
        const a = big(parent?.default_permissions?.a), d = big(parent?.default_permissions?.d);
        const nd = b.locked ? d | P_SEND : d;
        set.default_permissions = { a: Long.fromString(a.toString()), d: Long.fromString(nd.toString()) };
        data.default_permissions = { a: Number(a), d: Number(nd) };
      }
    }
    flags = [...new Set(flags)].sort().join("");
    if (b.closed === false) await col("threads").updateOne({_id:t.ch._id},{$set:{reopenedAt:new Date()}});
    set.description = data.description = threadDesc(t.parent, t.creator, flags);
    await col("channels").updateOne({ _id: t.ch._id }, { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) });
    await publishEvent(t.private ? t.ch._id : t.ch.server, { type: "ChannelUpdate", id: t.ch._id, data, clear }).catch(() => {});
    res.json({ ok: true });
  });

  route("/api/social/public/thread/delete", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, mod } = c;
    if (t.creator !== user && !mod) return res.status(403).json({ error: "Only the starter or a moderator can delete it" });
    await col("channels").deleteOne({ _id: t.ch._id });
    await col("messages").deleteMany({ channel: t.ch._id });
    await col("threads").deleteOne({ _id: t.ch._id });
    await col("thread_members").deleteMany({ thread: t.ch._id });
    if (t.private) {
      await publishEvent(t.ch._id, { type: "ChannelDelete", id: t.ch._id }).catch(() => {});
      for (const u of t.ch.recipients || []) await publishEvent(u, { type: "ChannelDelete", id: t.ch._id }).catch(() => {});
    } else {
      await col("servers").updateOne({ _id: t.ch.server }, { $pull: { channels: t.ch._id } });
      await publishEvent(t.ch.server, { type: "ChannelDelete", id: t.ch._id }).catch(() => {});
      await serverChannelsEvent(t.ch.server);
    }
    res.json({ ok: true });
  });

  // Join: anyone who can see a public thread; moderators for private ones (members are added by others)
  route("/api/social/public/thread/join", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, mod, isRecipient } = c;
    if (t.private) {
      if (!isRecipient) {
        if (!mod) return res.status(403).json({ error: "Someone in the thread has to add you" });
        try { await addRecipients(t, [user]); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
      }
    } else await setMember(t.ch._id, user, true);
    res.json({ ok: true });
  });

  route("/api/social/public/thread/leave", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, isRecipient } = c;
    if (t.private) { if (isRecipient) await removeRecipient(t, user); }
    else await setMember(t.ch._id, user, false);
    res.json({ ok: true });
  });

  // Add people: members of a thread (or moderators) can add anyone who can see the parent channel
  route("/api/social/public/thread/add", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, mod, isRecipient } = c;
    const ids = Array.isArray(req.body?.users) ? [...new Set(req.body.users.filter((x) => typeof x === "string"))].slice(0, 20) : [];
    if (!ids.length) return res.status(400).json({ error: "Pick someone to add" });
    if ((t.flags.includes("l") || t.flags.includes("c")) && !mod) return res.status(403).json({ error: "This thread is locked" });
    const members = await serverMembersAmong(t.serverId, ids);
    if (t.private) {
      if (!isRecipient && !mod) return res.status(403).json({ error: "Join the thread first" });
      try { await addRecipients(t, members); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
    } else {
      if (!mod && !(await publicMembers(t)).includes(user)) return res.status(403).json({ error: "Join the thread first" });
      for (const u of members) await setMember(t.ch._id, u, true);
    }
    res.json({ ok: true, added: members });
  });

  // Remove someone: moderators, or the starter of a private thread
  route("/api/social/public/thread/remove", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t, mod } = c;
    const target = String(req.body?.user || "");
    if (!target || target === user) return res.status(400).json({ error: "Use Leave thread instead" });
    if (!mod && !(t.private && t.creator === user)) return res.status(403).json({ error: "Only moderators can remove people" });
    if (t.private) { if ((t.ch.recipients || []).includes(target)) await removeRecipient(t, target); }
    else await setMember(t.ch._id, target, false);
    res.json({ ok: true });
  });

  route("/api/social/public/thread/members", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { t } = c;
    const members = t.private ? [...(t.ch.recipients || [])] : await publicMembers(t);
    res.set("cache-control", "no-store").json({ members, creator: t.creator, private: t.private });
  });

  // Delete my messages in a thread
  route("/api/social/public/thread/purge-mine", async (req, res) => {
    const c = await threadCtx(req, res); if (!c) return;
    const { user, t } = c;
    let total = 0;
    for (let round = 0; round < 20; round++) {
      const ids = (await col("messages").find({ channel: t.ch._id, author: user }, { projection: { _id: 1 } }).limit(500).toArray()).map((m) => m._id);
      if (!ids.length) break;
      await col("messages").deleteMany({ _id: { $in: ids }, author: user });
      await publishEvent(t.ch._id, { type: "BulkMessageDelete", channel: t.ch._id, ids }).catch(() => {});
      total += ids.length;
    }
    res.json({ ok: true, deleted: total });
  });

  // Message counts, last activity and membership for the Threads list. Private threads show up for
  // their members, and for moderators (with joinable: true when they aren't in yet).
  route("/api/social/public/thread/list", async (req, res) => {
    const user = await auth(req, res); if (!user) return;
    const serverId = String(req.body?.server || "");
    const server = await col("servers").findOne({ _id: serverId });
    const tp = server ? await threadPerms(user, server) : null;
    if (!tp) return res.status(403).json({ error: "No access" });
    const list = await col("threads").find({ server: serverId }).sort({ at: -1 }).limit(300).toArray();
    const parents = await col("channels").find({ server: serverId, _id: { $in: [...new Set(list.map(t => t.parent))] } }).toArray();
    const member = await col("server_members").findOne({ "_id.server": serverId, "_id.user": user });
    const visible = new Set(parents.filter(p => allowedChannel(user, server, p, member)).map(p => p._id));
    const ids = list.filter(t => visible.has(t.parent)).map((t) => t._id);
    const [counts, mine, chans, rows] = await Promise.all([
      col("messages").aggregate([{ $match: { channel: { $in: ids } } }, { $group: { _id: "$channel", n: { $sum: 1 } } }]).toArray(),
      col("messages").distinct("channel", { channel: { $in: ids }, author: user }),
      col("channels").find({ _id: { $in: ids } }, { projection: { last_message_id: 1, recipients: 1, name: 1, description: 1, channel_type: 1 } }).toArray(),
      col("thread_members").find({ thread: { $in: ids }, user }).toArray(),
    ]);
    const n = Object.fromEntries(counts.map((c) => [c._id, c.n]));
    const ch = Object.fromEntries(chans.map((c) => [c._id, c]));
    const posted = new Set(mine);
    const state = new Map(rows.map((r) => [r.thread, r.in]));
    const threads = [];
    for (const t of list) {
      const c = ch[t._id];
      if (!c) continue;
      const priv = c.channel_type === "Group";
      const inGroup = priv && (c.recipients || []).includes(user);
      if (priv && !inGroup && !tp.manage) continue;
      const joined = priv ? inGroup : state.has(t._id) ? state.get(t._id) : posted.has(t._id) || t.creator === user;
      const m = THREAD.exec(c.description || "");
      threads.push({
        id: t._id, parent: t.parent, creator: t.creator, at: t.at, count: n[t._id] || 0, last: c.last_message_id || null,
        joined, private: priv,
        ...(priv ? { name: c.name, closed: !!m?.[3].includes("c"), locked: !!m?.[3].includes("l"), members: (c.recipients || []).length, joinable: !inGroup } : {}),
      });
    }
    res.set("cache-control", "no-store").json({ threads, perms: tp });
  });

};
