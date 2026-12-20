const assert = require("node:assert/strict");
const register = require("./threads");
const owner = "A".repeat(26), member = "B".repeat(26), parent = "C".repeat(26);
const db = {
  servers: { s: { _id:"s", owner, channels:[parent], default_permissions:0 } },
  channels: { [parent]: { _id:parent, server:"s", channel_type:"TextChannel" } },
  server_members: {}, threads:{}, thread_settings:{}, thread_options:{}, thread_members:{}
};
function col(name) {
  const table = db[name];
  return {
    findOne: async q => name === "server_members" ? (q["_id.user"] === member ? { roles:[] } : null) : table[q._id],
    insertOne: async data => table[data._id] = data,
    countDocuments: async () => 0,
    updateOne: async (q,op) => Object.assign(table[q._id] ??= {}, op.$set)
  };
}
const routes = {};
register({post:(path,fn)=>routes[path.split("/").pop() === "save" ? "save" : path.split("/").pop()] = fn},
  { auth: async req=>req.user, col, big:v=>BigInt(v??0), publishEvent:async()=>{},
    canManage:async (user,s)=>user===s.owner, MANAGE_SERVER:2n });
async function run(path,user,body={},expected=200) {
  const res = {code:200, sendStatus(n){this.code=n}, set(){return this}, status(n){this.code=n;return this}, json(value){this.value=value}};
  await routes[path]({user,body:{server:"s",...body}},res,e=>{throw e});
  assert.equal(res.code,expected,JSON.stringify(res.value));
  return res.value;
}
(async()=>{
  assert.equal(Object.keys(routes).length,15);
  const options = {tags:["clips"],archiveHours:24,hideDownloads:true};
  await run("options",member,{channel:parent},403);
  await run("suppress",member,{channel:parent,message:"hidden"},403);
  await run("options",owner,{channel:parent,options:{...options,archiveHours:-1}},400);
  assert.deepEqual(await run("options",owner,{channel:parent,options}),options);
  await run("settings",member,{},403);
  await run("save",member,{},403);
  await run("save",owner,{roles:{default:{create:true,private:false,manage:false}}});
  assert.equal((await run("settings",owner)).roles.default.private,false);
  await run("create",member,{parent,name:"hidden"},403);
  const {id} = await run("create",owner,{parent,name:"test"});
  await run("update",owner,{id,name:"renamed",locked:true});
  assert.equal(db.channels[id].name,"renamed");
  db.servers.s.default_permissions=5242880;
  await run("options",member,{channel:parent,options},403);
  assert.deepEqual(await run("options",member,{channel:parent}),options);
  await run("update",member,{id,name:"forbidden"},403);
  await run("create",member,{parent,name:"private",private:true},403);
  await run("create",member,{parent,name:"public"});
  console.log("Thread route checks passed");
})().catch(e=>{console.error(e);process.exitCode=1});
