require('dotenv').config();
const express = require('express');
const axios = require('axios');
const mongoose = require('mongoose');
const cors = require('cors');
const { ulid } = require('ulid');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json());

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://database:27017/revolt';
const STEAM_API_KEY = process.env.STEAM_API_KEY;
const STEAM_CALLBACK_URL = process.env.STEAM_CALLBACK_URL || 'https://gangio.pro/api/steam/callback';
const STEAM_REALM = process.env.STEAM_REALM || 'https://gangio.pro';

if (!STEAM_API_KEY) {
  console.warn('STEAM_API_KEY is not set. /nowplaying will fail until configured.');
}

// MongoDB Schemas
const steamLinkSchema_v2 = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  personaName: String,
  steamId: { type: String, required: true }
}, { collection: 'steamlinks' }); // Explicitly use steamlinks collection

const SteamLinkModel = mongoose.model('SteamLinkV2', steamLinkSchema_v2);

const accountSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  email_normalised: { type: String, required: true, unique: true },
  password: { type: String, required: true },
  verification: {
    status: { type: String, default: 'Verified' }
  },
  disabled: { type: Boolean, default: false },
  lockout: {
    attempts: { type: Number, default: 0 },
    expiry: { type: Number, default: null }
  }
}, { collection: 'accounts' });

const Account = mongoose.model('Account', accountSchema);

const userSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  username: { type: String, required: true },
  username_normalized: { type: String, required: true },
  display_name: { type: String },
  discriminator: { type: String, required: true },
  badges: { type: Number, default: 0 },
  flags: { type: Number, default: 0 },
  privileged: { type: Boolean, default: false },
  bot: { type: Object, default: null },
  status: { presence: { type: String, default: 'Online' } },
  last_acknowledged_policy_change: { type: Number, required: true },
  profile: {
    content: { type: String }
  }
}, { collection: 'users', versionKey: false });

const User = mongoose.model('User', userSchema);

const activityHistorySchema = new mongoose.Schema({
  userId: { type: String, required: true },
  game: String,
  appid: String,
  iconUrl: String,
  logoUrl: String,
  updatedAt: { type: Date, default: Date.now }
}, { collection: 'activity_history_steam' });

// Index for efficient history fetching and upserting per game
activityHistorySchema.index({ userId: 1, appid: 1 }, { unique: true });
activityHistorySchema.index({ userId: 1, updatedAt: -1 });

const ActivityHistory = mongoose.model('ActivityHistorySteam', activityHistorySchema);

const sessionSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  user_id: { type: String, required: true },
  token: { type: String, required: true },
  name: { type: String, required: true },
  last_seen: { type: String, required: true }
}, { collection: 'sessions' });

const Session = mongoose.model('Session', sessionSchema);

mongoose.connect(MONGODB_URI)
  .then(() => console.log('Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));

// Cache owned games metadata
const OWNED_GAMES_TTL_MS = 6 * 60 * 60 * 1000;
const ownedGamesCache = new Map();

function steamIconUrl(appid, hash) {
  if (!hash) return null;
  return `https://media.steampowered.com/steamcommunity/public/images/apps/${appid}/${hash}.jpg`;
}

async function getOwnedGamesMap(steamId) {
  const now = Date.now();
  const cached = ownedGamesCache.get(steamId);
  if (cached && cached.expiresAt > now) return cached.games;

  const url = 'https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/';
  const response = await axios.get(url, {
    params: {
      key: STEAM_API_KEY,
      steamid: steamId,
      include_appinfo: 1,
      include_played_free_games: 1,
      format: 'json'
    }
  });

  const games = response.data?.response?.games || [];
  const map = new Map();
  for (const g of games) {
    if (!g?.appid) continue;
    map.set(String(g.appid), {
      name: g.name,
      img_icon_url: g.img_icon_url,
      img_logo_url: g.img_logo_url
    });
  }

  ownedGamesCache.set(steamId, { expiresAt: now + OWNED_GAMES_TTL_MS, games: map });
  return map;
}

function steamOpenIdRedirectUrl(userId) {
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': `${STEAM_CALLBACK_URL}?state=${encodeURIComponent(userId)}`,
    'openid.realm': STEAM_REALM,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select'
  });

  return `https://steamcommunity.com/openid/login?${params.toString()}`;
}

function steamOpenIdLoginUrl() {
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': `${STEAM_CALLBACK_URL.replace('/callback', '/login-callback')}`,
    'openid.realm': STEAM_REALM,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select'
  });

  return `https://steamcommunity.com/openid/login?${params.toString()}`;
}

function extractSteamIdFromClaimedId(claimedId) {
  const match = typeof claimedId === 'string' ? claimedId.match(/\/openid\/id\/(\d+)$/) : null;
  return match ? match[1] : null;
}

async function verifySteamAssertion(query) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) continue;
    if (typeof value === 'undefined') continue;
    params.set(key, String(value));
  }
  params.set('openid.mode', 'check_authentication');

  const resp = await axios.post('https://steamcommunity.com/openid/login', params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
  });

  return typeof resp.data === 'string' && resp.data.includes('is_valid:true');
}

// --- Linking Endpoints ---
app.get('/link', (req, res) => {
  const userId = req.query.userId;
  if (!userId || typeof userId !== 'string') return res.status(400).send('Missing userId');
  res.redirect(steamOpenIdRedirectUrl(userId));
});

app.get('/callback', async (req, res) => {
  const state = req.query.state;
  if (!state || typeof state !== 'string') return res.status(400).send('Missing state');
  try {
    const valid = await verifySteamAssertion(req.query);
    if (!valid) return res.status(401).send('Steam verification failed');
    const claimedId = req.query['openid.claimed_id'];
    const steamId = extractSteamIdFromClaimedId(claimedId);
    if (!steamId) return res.status(400).send('Unable to extract SteamID');
    await SteamLinkModel.findOneAndUpdate({ userId: state }, { $set: { userId: state, steamId }, $unset: { personaName: 1 } }, { upsert: true });
    res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Steam Linked - Gangio</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap');
        body { font-family: 'Inter', sans-serif; background-color: #0c0d10; color: white; overflow: hidden; }
        .steam-blue { color: #1b2838; }
        .steam-bg { background: linear-gradient(90deg, #1b2838 0%, #2a475e 100%); }
        .card { background: rgba(18, 19, 23, 0.7); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.05); }
        .accent { background: linear-gradient(135deg, #66c0f4 0%, #1b2838 100%); }
        .check-glow { box-shadow: 0 0 30px rgba(102, 192, 244, 0.3); }
        
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        .animate-in { animation: fadeIn 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
    </style>
</head>
<body class="flex items-center justify-center min-h-screen">
    <div class="absolute inset-0 overflow-hidden pointer-events-none">
        <div class="absolute -top-[25%] -left-[10%] w-[60%] h-[60%] rounded-full bg-blue-600/10 blur-[120px]"></div>
        <div class="absolute -bottom-[20%] -right-[10%] w-[50%] h-[50%] rounded-full bg-indigo-900/10 blur-[100px]"></div>
    </div>

    <div class="card p-10 rounded-[2.5rem] shadow-2xl max-w-md w-full text-center space-y-8 animate-in relative overflow-hidden">
        <div class="absolute top-4 right-4 opacity-10">
            <svg width="64" height="64" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M2.56967 20.0269C4.30041 25.7964 9.65423 30 15.9906 30C23.7274 30 29.9995 23.7318 29.9995 16C29.9995 8.26803 23.7274 2 15.9906 2C8.56634 2 2.49151 7.77172 2.01172 15.0699C2.01172 17.1667 2.01172 18.0417 2.56967 20.0269Z" fill="url(#paint0_linear_87_8314)"/>
                <path d="M15.2706 12.5629L11.8426 17.5395C11.0345 17.5028 10.221 17.7314 9.54572 18.1752L2.01829 15.0784C2.01829 15.0784 1.84411 17.9421 2.56999 20.0763L7.89147 22.2707C8.15866 23.464 8.97779 24.5107 10.1863 25.0142C12.1635 25.8398 14.4433 24.8988 15.2658 22.922C15.4799 22.4052 15.5797 21.8633 15.5652 21.3225L20.5904 17.8219C23.5257 17.8219 25.9114 15.4305 25.9114 12.4937C25.9114 9.55673 23.5257 7.16748 20.5904 7.16748C17.7553 7.16748 15.1117 9.64126 15.2706 12.5629ZM14.4469 22.5783C13.8103 24.1057 12.054 24.8303 10.5273 24.1946C9.82302 23.9014 9.29128 23.3642 8.98452 22.7237L10.7167 23.4411C11.8426 23.9098 13.1343 23.3762 13.6023 22.2514C14.0718 21.1254 13.5392 19.8324 12.4139 19.3637L10.6233 18.6222C11.3142 18.3603 12.0997 18.3507 12.8336 18.6559C13.5734 18.9635 14.1475 19.5428 14.4517 20.283C14.756 21.0233 14.7548 21.8404 14.4469 22.5783ZM20.5904 16.0434C18.6364 16.0434 17.0455 14.4511 17.0455 12.4937C17.0455 10.5379 18.6364 8.94518 20.5904 8.94518C22.5457 8.94518 24.1365 10.5379 24.1365 12.4937C24.1365 14.4511 22.5457 16.0434 20.5904 16.0434ZM17.9341 12.4883C17.9341 11.0159 19.127 9.82159 20.5964 9.82159C22.0671 9.82159 23.2599 11.0159 23.2599 12.4883C23.2599 13.9609 22.0671 15.1541 20.5964 15.1541C19.127 15.1541 17.9341 13.9609 17.9341 12.4883Z" fill="white"/>
                <defs>
                <linearGradient id="paint0_linear_87_8314" x1="16.0056" y1="2" x2="16.0056" y2="30" gradientUnits="userSpaceOnUse">
                <stop stop-color="#111D2E"/>
                <stop offset="0.21248" stop-color="#051839"/>
                <stop offset="0.40695" stop-color="#0A1B48"/>
                <stop offset="0.5811" stop-color="#132E62"/>
                <stop offset="0.7376" stop-color="#144B7E"/>
                <stop offset="0.87279" stop-color="#136497"/>
                <stop offset="1" stop-color="#1387B8"/>
                </linearGradient>
                </defs>
            </svg>
        </div>
        <div class="flex justify-center">
            <div class="w-24 h-24 accent rounded-3xl flex items-center justify-center check-glow rotate-12 transition-transform hover:rotate-0 duration-500">
                <svg class="w-12 h-12 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="3" d="M5 13l4 4L19 7"></path>
                </svg>
            </div>
        </div>

        <div class="space-y-3">
            <h1 class="text-4xl font-extrabold tracking-tight text-white">Steam Linked!</h1>
            <p class="text-zinc-400 text-lg leading-relaxed">Your Steam account has been successfully synchronized with Gangio.</p>
        </div>

        <div class="py-2">
            <div class="h-px bg-white/5 w-full"></div>
        </div>

        <div class="space-y-4">
            <p class="text-sm text-zinc-500 font-medium">You can now close this window and return to the application.</p>
            <div class="flex flex-col gap-3">
                <button onclick="window.close()" class="w-full py-4 bg-white text-black font-bold rounded-2xl hover:bg-zinc-200 transition-all active:scale-[0.98]">
                    Close Window
                </button>
                <a id="app-redirect" href="gangio://" class="w-full py-4 bg-white/5 text-zinc-300 font-bold rounded-2xl border border-white/10 hover:bg-white/10 transition-all text-center">
                    Return to App
                </a>
            </div>
        </div>
    </div>

    <script>
        // Try to redirect back to the app automatically if we're on a desktop protocol
        window.onload = () => {
            const protocols = ['gangio://', 'stoat://', 'revolt://'];
            let current = 0;
            
            const tryNext = () => {
                if (current >= protocols.length) return;
                const proto = protocols[current++];
                console.log('Attempting redirect to:', proto);
                
                // Use a hidden iframe to try deep linking without navigating away
                const iframe = document.createElement('iframe');
                iframe.style.display = 'none';
                iframe.src = proto;
                document.body.appendChild(iframe);
                
                setTimeout(() => {
                    document.body.removeChild(iframe);
                    tryNext();
                }, 500);
            };
            
            // Wait a second then try deep linking
            setTimeout(tryNext, 1000);
            
            // Update button if we suspect a specific protocol
            const btn = document.getElementById('app-redirect');
            if (window.navigator.userAgent.toLowerCase().includes('gangio')) {
                btn.href = 'gangio://';
            }
        };
    </script>
</body>
</html>
      `);
  } catch (error) {
    res.status(500).send('Failed to link Steam');
  }
});

// --- Login Endpoints ---
app.get('/login', (req, res) => {
  res.redirect(steamOpenIdLoginUrl());
});

app.get('/login-callback', async (req, res) => {
  try {
    const valid = await verifySteamAssertion(req.query);
    if (!valid) return res.status(401).send('Steam verification failed');
    const claimedId = req.query['openid.claimed_id'];
    const steamId = extractSteamIdFromClaimedId(claimedId);
    if (!steamId) return res.status(400).send('Unable to extract SteamID');

    let link = await SteamLinkModel.findOne({ steamId });
    let userId;

    if (!link) {
      console.log(`Steam user ${steamId} not found, creating account...`);
      // Fetch steam profile for name/avatar
      const steamResp = await axios.get('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/', {
        params: { key: STEAM_API_KEY, steamids: steamId }
      });
      const player = steamResp.data?.response?.players?.[0];
      const steamName = player?.personaname || `SteamUser_${steamId.slice(-6)}`;

      // Sanitize username (simplified)
      const username = steamName.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 32) || `User_${steamId.slice(-6)}`;

      userId = ulid();
      const email = `steam_${steamId}@gangio.pro`;

      // Create Account
      await Account.create({
        _id: userId,
        email,
        email_normalised: email.toLowerCase(),
        password: '$argon2i$v=19$m=4096,t=3,p=1$placeholder$placeholder', // Invalid hash
        verification: { status: 'Verified' }
      });

      // Create User
      const finalUsername = username.length < 2 ? `${username}_steam` : username;
      await User.create({
        _id: userId,
        username: finalUsername,
        username_normalized: finalUsername.toLowerCase(),
        display_name: steamName,
        discriminator: Math.floor(1000 + Math.random() * 8999).toString(),
        last_acknowledged_policy_change: Date.now(),
        profile: {
          content: `Steam user: ${steamId}`
        }
      });

      // Create Link
      link = await SteamLinkModel.create({ userId, steamId });
      console.log(`Created new user ${userId} for steamId ${steamId}`);
    } else {
      userId = link.userId;
    }

    const sessionId = ulid();
    const token = crypto.randomBytes(48).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');

    await Session.create({
      _id: sessionId,
      user_id: userId,
      token,
      name: `Steam Login (${req.headers['user-agent']?.split(' ')[0] || 'Browser'})`,
      last_seen: new Date().toISOString()
    });

    res.send(`
      <script>
        if (window.opener) {
          window.opener.postMessage({
            type: 'STEAM_LOGIN_SUCCESS',
            session: { _id: '${sessionId}', token: '${token}', userId: '${userId}' }
          }, '*');
          window.close();
        } else {
          document.body.innerHTML = '<h1>Login successful!</h1>';
        }
      </script>
    `);
  } catch (error) {
    console.error('Steam login-callback error:', error);
    res.redirect(`${STEAM_REALM}/login?error=steam_internal_error`);
  }
});

// --- Other Endpoints ---
app.get('/nowplaying/:userId', async (req, res) => {
  const { userId } = req.params;
  try {
    const link = await SteamLinkModel.findOne({ userId });
    if (!link) return res.status(404).json({ error: 'Not linked' });
    const response = await axios.get('https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/', {
      params: { key: STEAM_API_KEY, steamids: link.steamId }
    });
    const player = response.data?.response?.players?.[0];
    if (!player) return res.json({ isPlaying: false });

    if (player.personaname && player.personaname !== link.personaName) {
      await SteamLinkModel.updateOne({ userId, steamId: link.steamId },
        { $set: { personaName: player.personaname } }).catch(() => {});
    }
    const result = { isPlaying: false, recent: [] };

    if (player.gameid) {
      let game = player.gameextrainfo;
      let iconUrl = null, logoUrl = null;
      try {
        const ownedMap = await getOwnedGamesMap(link.steamId);
        const info = ownedMap.get(String(player.gameid));
        if (info) {
          game = info.name || game;
          iconUrl = steamIconUrl(player.gameid, info.img_icon_url);
          logoUrl = steamIconUrl(player.gameid, info.img_logo_url);
        }
      } catch (e) { }
      result.isPlaying = true;
      result.game = game;
      result.iconUrl = iconUrl;
      result.logoUrl = logoUrl;
      result.appid = player.gameid;

      // Update history (upsert per game)
      await ActivityHistory.findOneAndUpdate(
        { userId, appid: String(player.gameid) },
        { game, iconUrl, logoUrl, updatedAt: new Date() },
        { upsert: true }
      ).catch(() => {});
    }

    // Always fetch recently played games to have a history
    try {
      const recentResp = await axios.get('https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v0001/', {
        params: { key: STEAM_API_KEY, steamid: link.steamId, count: 5 }
      });
      const recentGames = recentResp.data?.response?.games || [];
      
      if (recentGames.length > 0) {
        result.recent = recentGames.map(g => ({
          appid: g.appid,
          name: g.name,
          iconUrl: steamIconUrl(g.appid, g.img_icon_url),
          logoUrl: steamIconUrl(g.appid, g.img_logo_url),
          playtime_2weeks: g.playtime_2weeks
        }));
      } else {
        // FALLBACK: Get all owned games and find the last played one
        const ownedResp = await axios.get('https://api.steampowered.com/IPlayerService/GetOwnedGames/v0001/', {
          params: { 
            key: STEAM_API_KEY, 
            steamid: link.steamId, 
            include_appinfo: 1,
            include_played_free_games: 1,
            format: 'json'
          }
        });
        const allGames = ownedResp.data?.response?.games || [];
        if (allGames.length > 0) {
          // Sort by last played time
          const sorted = allGames.filter(g => g.rtime_last_played).sort((a, b) => b.rtime_last_played - a.rtime_last_played);
          if (sorted.length > 0) {
            result.recent = sorted.slice(0, 5).map(g => ({
              appid: g.appid,
              name: g.name,
              iconUrl: steamIconUrl(g.appid, g.img_icon_url),
              logoUrl: steamIconUrl(g.appid, g.img_logo_url),
              last_played: g.rtime_last_played
            }));
          }
        }
      }

      // If still empty, check internal history
      if (result.recent.length === 0) {
        const history = await ActivityHistory.find({ userId }).sort({ updatedAt: -1 }).limit(5);
        if (history.length > 0) {
          result.recent = history.map(h => ({
            appid: h.appid,
            name: h.game,
            iconUrl: h.iconUrl,
            logoUrl: h.logoUrl,
            last_played: Math.floor(h.updatedAt.getTime() / 1000)
          }));
        }
      }
    } catch (e) { }

    return res.json(result);
  } catch (error) {
    res.status(500).json({ error: 'Failed' });
  }
});

app.post('/disconnect/:userId', async (req, res) => {
  await SteamLinkModel.deleteOne({ userId: req.params.userId });
  res.json({ success: true });
});

app.get('/status/:userId', async (req, res) => {
  const link = await SteamLinkModel.findOne({ userId: req.params.userId });
  res.json({ connected: !!link });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Steam service on ${PORT}`));
