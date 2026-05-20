const amqp = require("amqplib");

const RABBITMQ_URL = "amqp://rabbituser:rabbitpass@localhost"; // Run this outside or update for container

async function testRinging() {
  try {
    const conn = await amqp.connect(RABBITMQ_URL);
    const channel = await conn.createChannel();
    await channel.assertExchange("calls", "topic", { durable: true });
    
    const q = await channel.assertQueue("", { exclusive: true });
    await channel.bindQueue(q.queue, "calls", "call.#");

    console.log("Waiting for ringing events... (Press Ctrl+C to stop)");

    channel.consume(q.queue, (msg) => {
      if (msg.content) {
        console.log(" [!] RINGING RECEIVED:", msg.content.toString());
      }
    }, { noAck: true });
  } catch (err) {
    console.error("Error:", err);
  }
}

testRinging();
