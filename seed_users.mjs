import { Long, MongoClient } from 'mongodb';
import { ulid } from 'ulid';

const MONGO_URL = process.env.MONGODB || 'mongodb://172.18.0.2:27017';
const DB_NAME = 'revolt';
const SERVER_ID = '01KKXJ9KX32ADREV7EET4SQ1QR';
const CHANNEL_ID = '01KKXJ9R30985559M38P7W7RPE';
const ADMIN_ROLE_ID = '01KKXJB3GVGK5XARS44R046EPC';
const MEMBER_ROLE_NAME = 'Member';

const usersData = [
    { username: 'Sonix', display_name: 'Sonix 🌻', bio: 'Living life one day at a time.' },
    { username: 'ian_brandon', display_name: 'Ian Brandon Anderson', bio: 'Creative mind and passionate coder.' },
    { username: 'Axtor', display_name: 'Axtor', bio: 'Gamer, dreamer, and tech enthusiast.' },
    { username: 'ikun', display_name: 'ikun', bio: 'Always learning, always growing.' },
    { username: 'gt4', display_name: 'gt4', bio: 'Speed is everything.' },
    { username: '4inarik', display_name: '4inarik', bio: 'Exploring the digital frontier.' },
    { username: 'LLFLLFF', display_name: 'LLFLLFF', bio: 'Just here for the vibes.' },
    { username: 'dwight_schrute', display_name: 'dwight schrute', bio: 'Assistant to the Regional Manager.' },
    { username: 'jieyu', display_name: 'jieyu', bio: 'Finding beauty in simplicity.' },
    { username: 'Hush_Please', display_name: 'Hush_Please', bio: 'Silence is golden.' },
    { username: 'Darcy', display_name: 'Darcy', bio: 'Lover of books and quiet afternoons.' },
    { username: 'seiun', display_name: 'seiun', bio: 'Chasing stars and dreams.' },
    { username: 'Cos', display_name: 'Cos', bio: 'Mathematics and logic.' },
    { username: 'Stuntman', display_name: 'Stuntman PixelJudge.com', bio: 'Living on the edge.' },
    { username: 'TonyMontana', display_name: 'Tony Montana', bio: 'The world is yours.' },
    { username: 'Konk3r1', display_name: 'Konk3r1', bio: 'Conquering one challenge at a time.' },
    { username: 'Coyote30', display_name: 'Coyote30', bio: 'Wandering the digital desert.' },
    { username: 'Dekkary', display_name: 'Dekkary', bio: 'Art and soul.' },
    { username: 'LosT_SouL', display_name: '[NU NRG] LosT_SouL_VL', bio: 'Lost in the rhythm.' },
    { username: 'luckz', display_name: 'luckz', bio: 'Feeling lucky today!' },
    { username: 'pennt', display_name: 'pennt', bio: 'Writing my own story.' },
    { username: 'FatMac', display_name: 'Fat Mac', bio: 'Cultivating mass.' },
    { username: 'xxadonisxx', display_name: 'xxadonisxx', bio: 'Perfection is a journey.' },
    { username: 'Dokiiin', display_name: 'Dokiiin', bio: 'Anime and chill.' },
    { username: 'OrangAsli', display_name: 'Orang Asli', bio: 'Back to the roots.' },
    { username: 'Hyptronic', display_name: 'Hyptronic', bio: 'Electric vibes.' },
    { username: 'tnka', display_name: 'tnka ☄️', bio: 'Sky is not the limit.' },
    { username: 'PeaceOfMind', display_name: 'Peace|Of Mind', bio: 'Inner peace is the goal.' },
    { username: 'Insan', display_name: 'İnsan', bio: 'Human after all.' },
    { username: 'vbmnvbn', display_name: 'vbmnvbn', bio: 'Just typing away.' },
    { username: 'OrgeLambart', display_name: 'Orge Lambart', bio: 'Medieval enthusiast.' },
    { username: 'Qchin', display_name: 'Qchin', bio: 'Cooking up some code.' },
    { username: 'Namir', display_name: 'Namir', bio: 'Tiger at heart.' },
    { username: 'Rendezvous', display_name: 'Rendezvous', bio: 'Meet me at the intersection.' },
    { username: 'MEHXO', display_name: 'MEHXO', bio: 'Mystery and shadows.' },
    { username: 'Pluvius', display_name: 'Pluvius', bio: 'Lover of rain.' },
    { username: 'SaveYou', display_name: 'Save you from anything.', bio: 'Here to help.' },
    { username: 'GlinnTwein', display_name: 'GlinnTwein', bio: 'Twin souls.' },
    { username: 'ADuck', display_name: 'A Duck', bio: 'Quack quack.' },
    { username: 'LuFeTT', display_name: 'LuFeTT', bio: 'Bounty hunter.' },
    { username: 'MoneyLead', display_name: 'MoneyLead 🔥', bio: 'Chasing the bag.' },
    { username: 'CatRevolution', display_name: 'CatRevolution', bio: 'The feline uprising.' },
    { username: 'K_miK', display_name: 'K-miK', bio: 'Experimental sounds.' },
    { username: 'an0rose', display_name: 'an0rose', bio: 'A rose by any other name.' },
    { username: 'PraX', display_name: 'PraX', bio: 'Practice makes perfect.' }
];

async function seed() {
    const client = await MongoClient.connect(MONGO_URL);
    const db = client.db(DB_NAME);

    const server = await db.collection('servers').findOne(
        { _id: SERVER_ID },
        { projection: { roles: 1, default_permissions: 1 } }
    );

    if (!server) {
        throw new Error(`Server not found: ${SERVER_ID}`);
    }

    let memberRoleId = null;
    for (const [rid, role] of Object.entries(server.roles || {})) {
        if (role?.name === MEMBER_ROLE_NAME) {
            memberRoleId = rid;
            break;
        }
    }

    if (!memberRoleId) {
        memberRoleId = ulid();
        await db.collection('servers').updateOne(
            { _id: SERVER_ID },
            {
                $set: {
                    [`roles.${memberRoleId}`]: {
                        _id: memberRoleId,
                        name: MEMBER_ROLE_NAME,
                        permissions: { a: Long.fromNumber(0), d: Long.fromNumber(0) },
                        rank: Long.fromNumber(1),
                        hoist: false,
                    },
                },
            }
        );
    }

    for (let i = 0; i < usersData.length; i++) {
        const data = usersData[i];
        const existing = await db.collection('users').findOne(
            { username: data.username },
            { projection: { _id: 1 } }
        );

        const userId = existing?._id ?? ulid();
        const username_lower = data.username.toLowerCase();
        const discriminator = String(1000 + i);
        
        if (!existing) {
            const user = {
                _id: userId,
                username: data.username,
                username_normalized: username_lower,
                display_name: data.display_name,
                discriminator,
                last_acknowledged_policy_change: Long.fromNumber(Date.now()),
                bot: null,
                password_hash: '$2b$12$LQv3c1V.N1Z11111111111.111111111111111111111111111111', // Dummy hash
                flags: 0,
                badges: 0,
                profile: {
                    content: data.bio,
                },
            };

            await db.collection('users').insertOne(user);
        } else {
            // Backfill fields that the API expects to exist on users.
            // (When missing, the API may fail to hydrate server members.)
            await db.collection('users').updateOne(
                { _id: userId },
                {
                    $set: {
                        username_normalized: username_lower,
                        display_name: data.display_name,
                        'profile.content': data.bio,
                        discriminator,
                        last_acknowledged_policy_change: Long.fromNumber(Date.now()),
                    },
                    $unset: {
                        avatar: "",
                    },
                }
            );
        }

        // Add to server (Stoat uses `server_members`)
        await db.collection('server_members').updateOne(
            {
                _id: {
                    server: SERVER_ID,
                    user: userId,
                },
            },
            {
                $setOnInsert: {
                    joined_at: Long.fromNumber(Date.now()),
                },
                $set: {
                    roles: [memberRoleId],
                },
            },
            { upsert: true }
        );

        console.log(`${existing ? 'Ensured membership for' : 'Created user'}: ${data.username}`);
    }

    await client.close();
}

seed().catch(console.error);
