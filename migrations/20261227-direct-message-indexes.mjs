// Run once with MONGODB_URI and MONGODB_DATABASE set to the app database.
// Both branches of find_direct_messages need an index for an indexed $or.
import { MongoClient } from "mongodb";

const { MONGODB_URI, MONGODB_DATABASE } = process.env;
if (!MONGODB_URI || !MONGODB_DATABASE) throw new Error("Specify MONGODB_URI and MONGODB_DATABASE");
const client = new MongoClient(MONGODB_URI);
try {
  const channels = client.db(MONGODB_DATABASE).collection("channels");
  const existing = await channels.indexes();
  for (const field of ["recipients", "user"]) {
    const key = { [field]: 1, channel_type: 1 };
    if (existing.some(index => JSON.stringify(index.key) === JSON.stringify(key))) continue;
    await channels.createIndex(key, { name: "dm_lookup_" + field, sparse: true });
  }
} finally {
  await client.close();
}
