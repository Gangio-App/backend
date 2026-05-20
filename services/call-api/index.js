const express = require("express");
const { MongoClient } = require("mongodb");
const { AccessToken } = require("livekit-server-sdk");
const amqp = require("amqplib");
const cors = require("cors");
const http = require("http");
const { WebSocketServer } = require("ws");
require("dotenv").config();

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3300;
const MONGODB_URI = process.env.MONGODB_URI || "mongodb://database:27017";
const DB_NAME = "revolt";
const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY || "3e9e7bb13d53";
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET || "c39c60d951180f2ac8ede5981fb3dccf48b8a2382e9e5153";
const RABBITMQ_URL = process.env.RABBITMQ_URL || "amqp://rabbituser:rabbitpass@rabbit";

let db, mqChannel;

// Store connected clients for real-time ringing
const clients = new Map(); // userId -> Set of WS connections

async function init() {
  try {
    // Connect to MongoDB
    const mongoClient = new MongoClient(MONGODB_URI);
    await mongoClient.connect();
    db = mongoClient.db(DB_NAME);
    console.log("[Call API] Connected to MongoDB");

    // Connect to RabbitMQ
    const rabbitConn = await amqp.connect(RABBITMQ_URL);
    mqChannel = await rabbitConn.createChannel();
    await mqChannel.assertExchange("calls", "topic", { durable: true });
    console.log("[Call API] Connected to RabbitMQ");

    // Process RabbitMQ events to notify active WS clients
    const q = await mqChannel.assertQueue("", { exclusive: true });
    await mqChannel.bindQueue(q.queue, "calls", "call.#");
    mqChannel.consume(q.queue, (msg) => {
      if (msg.content) {
        const event = JSON.parse(msg.content.toString());
        if (event.type === "CALL_INITIATED" && event.recipientId) {
          notifyUser(event.recipientId, event);
        }
      }
    }, { noAck: true });

  } catch (err) {
    console.error("[Call API] Initialization Error:", err);
    process.exit(1);
  }
}

/**
 * Notify a user via WebSockets
 */
function notifyUser(userId, message) {
  const userConnections = clients.get(userId);
  if (userConnections) {
    userConnections.forEach(ws => {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(message));
      }
    });
  }
}

/**
 * Handle WS connections
 */
wss.on("connection", (ws, req) => {
  // Very simple auth for testing: ws://...?userId=...
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const userId = url.searchParams.get("userId");

    if (userId) {
      if (!clients.has(userId)) clients.set(userId, new Set());
      clients.get(userId).add(ws);
      console.log(`[WS] User ${userId} connected`);

      ws.on("close", () => {
        if (clients.has(userId)) {
          clients.get(userId).delete(ws);
          if (clients.get(userId).size === 0) clients.delete(userId);
        }
        console.log(`[WS] User ${userId} disconnected`);
      });
    }
  } catch (e) {
    console.error("[WS] Connection error:", e);
  }
});

/**
 * Generate a LiveKit token for a given channel and user
 */
app.post("/api/call/start", async (req, res) => {
  const { channelId, userId } = req.body;

  if (!channelId || !userId) {
    return res.status(400).json({ error: "Missing channelId or userId" });
  }

  try {
    // 1. Verify channel is a DM
    const channel = await db.collection("channels").findOne({ _id: channelId });
    if (!channel) {
      return res.status(404).json({ error: "Channel not found" });
    }

    if (channel.channel_type !== "DirectMessage") {
      return res.status(403).json({ error: "Voice calls are only supported in Direct Messages" });
    }

    // 2. Generate LiveKit token
    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity: userId,
    });
    at.addGrant({ 
      roomJoin: true, 
      room: channelId, 
      canPublish: true, 
      canSubscribe: true 
    });
    const token = await at.toJwt();

    // 3. Queue call event to RabbitMQ for scaling/notifications
    const callEvent = {
      type: "CALL_INITIATED",
      channelId,
      callerId: userId,
      recipientId: channel.recipients?.find(r => r !== userId), // For DM, other user
      timestamp: new Date().toISOString()
    };

    mqChannel.publish("calls", `call.${channelId}`, Buffer.from(JSON.stringify(callEvent)));
    console.log(`[Call API] Call initiated in ${channelId} by ${userId}`);

    res.json({ 
      success: true,
      token, 
      room: channelId,
      livekitUrl: process.env.LIVEKIT_URL || "ws://localhost:7881"
    });
  } catch (err) {
    console.error("[Call API] post /api/call/start Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

/**
 * Health check endpoint
 */
app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

server.listen(PORT, () => {
  console.log(`[Call API] Listening on port ${PORT}`);
});

init();
