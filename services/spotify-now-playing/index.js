require('dotenv').config();
const express = require('express');
const axios = require('axios');
const mongoose = require('mongoose');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

// MongoDB Schema
const spotifyTokenSchema = new mongoose.Schema({
    userId: { type: String, required: true, unique: true },
    profileId: String,
    profileName: String,
    profileChecked: Date,
    accessToken: String,
    refreshToken: String,
    expiresAt: Date
});

const SpotifyToken = mongoose.model('SpotifyToken', spotifyTokenSchema);

const activityHistorySchema = new mongoose.Schema({
    userId: { type: String, required: true },
    title: String,
    artist: String,
    albumArt: String,
    url: String,
    updatedAt: { type: Date, default: Date.now }
}, { collection: 'activity_history_spotify' });

// Index for efficient history fetching and upserting per track
activityHistorySchema.index({ userId: 1, title: 1, artist: 1 }, { unique: true });
activityHistorySchema.index({ userId: 1, updatedAt: -1 });

const ActivityHistorySpotify = mongoose.model('ActivityHistorySpotify', activityHistorySchema);

mongoose.connect(process.env.MONGODB_URI || 'mongodb://database:27017/revolt')
    .then(() => console.log('Connected to MongoDB'))
    .catch(err => console.error('MongoDB connection error:', err));

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI;

console.log('Microservice initialized with:');
console.log('CLIENT_ID length:', CLIENT_ID?.length || 0);
console.log('CLIENT_SECRET length:', CLIENT_SECRET?.length || 0);
console.log('REDIRECT_URI:', REDIRECT_URI);

// Helper: Refresh Token
async function refreshSpotifyToken(tokenDoc) {
    try {
        const response = await axios.post('https://accounts.spotify.com/api/token', new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: tokenDoc.refreshToken,
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET
        }).toString(), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        tokenDoc.accessToken = response.data.access_token;
        tokenDoc.expiresAt = new Date(Date.now() + response.data.expires_in * 1000);
        if (response.data.refresh_token) {
            tokenDoc.refreshToken = response.data.refresh_token;
        }
        await tokenDoc.save();
        return tokenDoc.accessToken;
    } catch (error) {
        console.error('Error refreshing token:', error.response?.data || error.message);
        throw error;
    }
}

// Keep OAuth authorization aligned with the server-side token exchange.
app.get('/authorize', (req, res) => {
    const { userId } = req.query;
    if (typeof userId !== 'string' || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(userId)) {
        return res.status(400).send('Invalid user');
    }
    if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI) return res.sendStatus(503);
    const params = new URLSearchParams({
        client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT_URI,
        scope: 'user-read-currently-playing', state: userId
    });
    res.set('Cache-Control', 'no-store').redirect('https://accounts.spotify.com/authorize?' + params);
});

// OAuth Callback
app.get('/callback', async (req, res) => {
    const { code, state } = req.query; // 'state' should be the userId passed during initial auth redirect
    
    if (!code || !state) {
        return res.status(400).send('Missing code or state');
    }

    try {
        console.log('Exchanging code for token...');
        console.log('Redirect URI used:', REDIRECT_URI);
        const response = await axios.post('https://accounts.spotify.com/api/token', new URLSearchParams({
            grant_type: 'authorization_code',
            code: code,
            redirect_uri: REDIRECT_URI,
            client_id: CLIENT_ID,
            client_secret: CLIENT_SECRET
        }).toString(), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        const { access_token, refresh_token, expires_in } = response.data;
        console.log('Successfully received tokens from Spotify');
        
        await SpotifyToken.findOneAndUpdate(
            { userId: state },
            {
                profileId: null, profileName: null, profileChecked: null,
                accessToken: access_token,
                refreshToken: refresh_token,
                expiresAt: new Date(Date.now() + expires_in * 1000)
            },
            { upsert: true }
        );

        // Sync initial status
        try {
            const playbackResponse = await axios.get('https://api.spotify.com/v1/me/player', {
                headers: { 'Authorization': `Bearer ${access_token}` }
            });
            if (playbackResponse.status === 200 && playbackResponse.data?.is_playing) {
                const track = playbackResponse.data.item;
                // Note: We'd need a way to call Stoat's internal API here to update the user's status
                // For now, the frontend component will handle live updates.
            }
        } catch (e) {
            console.error('Initial status sync failed');
        }

        res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Spotify Linked - Gangio</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&display=swap');
        body { font-family: 'Inter', sans-serif; background-color: #0c0d10; color: white; overflow: hidden; }
        .spotify-green { color: #1DB954; }
        .spotify-bg { background: linear-gradient(135deg, #1DB954 0%, #191414 100%); }
        .card { background: rgba(18, 19, 23, 0.7); backdrop-filter: blur(20px); border: 1px solid rgba(255, 255, 255, 0.05); }
        .accent { background: linear-gradient(135deg, #1DB954 0%, #121212 100%); }
        .check-glow { box-shadow: 0 0 30px rgba(29, 185, 84, 0.3); }
        
        @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
        .animate-in { animation: fadeIn 0.6s cubic-bezier(0.16, 1, 0.3, 1) forwards; }
    </style>
</head>
<body class="flex items-center justify-center min-h-screen">
    <div class="absolute inset-0 overflow-hidden pointer-events-none">
        <div class="absolute -top-[25%] -left-[10%] w-[60%] h-[60%] rounded-full bg-green-600/10 blur-[120px]"></div>
        <div class="absolute -bottom-[20%] -right-[10%] w-[50%] h-[50%] rounded-full bg-emerald-900/10 blur-[100px]"></div>
    </div>

    <div class="card p-10 rounded-[2.5rem] shadow-2xl max-w-md w-full text-center space-y-8 animate-in relative overflow-hidden">
        <div class="absolute top-4 right-4 opacity-10">
            <svg class="w-16 h-16" viewBox="0 0 48 48" version="1.1" xmlns="http://www.w3.org/2000/svg">
                <g fill="#1DB954">
                    <path d="M224,460 C210.8,460 200,470.8 200,484 C200,497.2 210.8,508 224,508 C237.2,508 248,497.2 248,484 C248,470.8 237.32,460 224,460 M238.16,481.36 C230.48,476.8 217.64,476.32 210.32,478.6 C209.12,478.96 207.92,478.24 207.56,477.16 C207.2,475.96 207.92,474.76 209,474.4 C217.52,471.88 231.56,472.36 240.44,477.64 C241.52,478.24 241.88,479.68 241.28,480.76 C240.68,481.6 239.24,481.96 238.16,481.36 M237.92,488.08 C237.32,488.92 236.24,489.28 235.4,488.68 C228.92,484.72 219.08,483.52 211.52,485.92 C210.56,486.16 209.48,485.68 209.24,484.72 C209,483.76 209.48,482.68 210.44,482.44 C219.2,479.8 230,481.12 237.44,485.68 C238.16,486.04 238.52,487.24 237.92,488.08 M235.04,494.68 C234.56,495.4 233.72,495.64 233,495.16 C227.36,491.68 220.28,490.96 211.88,492.88 C211.04,493.12 210.32,492.52 210.08,491.8 C209.84,490.96 210.44,490.24 211.16,490 C220.28,487.96 228.2,488.8 234.44,492.64 C235.28,493 235.4,493.96 235.04,494.68" transform="translate(-200, -460)" />
                </g>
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
            <h1 class="text-4xl font-extrabold tracking-tight text-white">Spotify Linked!</h1>
            <p class="text-zinc-400 text-lg leading-relaxed">Your Spotify account has been successfully synchronized with Gangio.</p>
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
        console.error('OAuth error status:', error.response?.status);
        console.error('OAuth error data:', JSON.stringify(error.response?.data));
        console.error('OAuth error message:', error.message);
        res.status(500).send(`Authentication failed: ${error.response?.data?.error_description || error.message}`);
    }
});

// Now Playing Endpoint
app.get('/nowplaying/:userId', async (req, res) => {
    const { userId } = req.params;
    
    try {
        const tokenDoc = await SpotifyToken.findOne({ userId });
        if (!tokenDoc) {
            return res.status(404).json({ error: 'User not linked to Spotify' });
        }

        let token = tokenDoc.accessToken;
        if (new Date() >= tokenDoc.expiresAt) {
            token = await refreshSpotifyToken(tokenDoc);
        }

        // Resolve the public profile once per day, including accounts linked before this feature.
        if (!tokenDoc.profileChecked || Date.now() - tokenDoc.profileChecked.getTime() > 86400000) {
            const claim = await SpotifyToken.updateOne(
                { _id: tokenDoc._id, accessToken: token, profileChecked: tokenDoc.profileChecked ?? null },
                { $set: { profileChecked: new Date() } });
            if (claim.modifiedCount) {
                try {
                    const { data } = await axios.get('https://api.spotify.com/v1/me', {
                        headers: { Authorization: 'Bearer ' + token }, timeout: 2500
                    });
                    if (data.id) await SpotifyToken.updateOne({ _id: tokenDoc._id, accessToken: token },
                        { $set: { profileId: data.id, profileName: data.display_name || data.id } });
                } catch {
                    await SpotifyToken.updateOne({ _id: tokenDoc._id, accessToken: token },
                        { $set: { profileChecked: new Date(Date.now() - 86100000) } });
                }
            }
        }
        // Use 'currently-playing' to get just the track
        let response = await axios.get('https://api.spotify.com/v1/me/player/currently-playing', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.status === 200 && response.data && response.data.item) {
            const track = response.data.item;
            const isPlaying = response.data.is_playing;
            
            const result = {
                isPlaying,
                isRecent: !isPlaying,
                playedAt: isPlaying ? undefined : new Date().toISOString(),
                title: track.name,
                artist: track.artists.map(a => a.name).join(', '),
                album: track.album.name,
                albumArt: track.album.images[0]?.url,
                url: track.external_urls.spotify,
                progress_ms: response.data.progress_ms,
                duration_ms: track.duration_ms,
                is_local: track.is_local,
                popularity: track.popularity,
                preview_url: track.preview_url,
                track_number: track.track_number,
                type: track.type,
                uri: track.uri,
                explicit: track.explicit,
                recent: []
            };

            // Update history (upsert per track)
            await ActivityHistorySpotify.findOneAndUpdate(
                { userId, title: result.title, artist: result.artist },
                { 
                    albumArt: result.albumArt, 
                    url: result.url,
                    updatedAt: new Date()
                },
                { upsert: true }
            ).catch(() => {});

            // Fetch history list to return
            const historyList = await ActivityHistorySpotify.find({ userId }).sort({ updatedAt: -1 }).limit(5);
            result.recent = historyList.map(h => ({
                title: h.title,
                artist: h.artist,
                albumArt: h.albumArt,
                url: h.url,
                playedAt: h.updatedAt
            }));

            return res.json(result);
        }

        // FALLBACK: Get recently played tracks
        const recentResponse = await axios.get('https://api.spotify.com/v1/me/player/recently-played?limit=1', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (recentResponse.status === 200 && recentResponse.data && recentResponse.data.items && recentResponse.data.items.length > 0) {
            const recent = recentResponse.data.items[0];
            const track = recent.track;
            const result = {
                isPlaying: false,
                isRecent: true,
                playedAt: recent.played_at,
                title: track.name,
                artist: track.artists.map(a => a.name).join(', '),
                album: track.album.name,
                albumArt: track.album.images[0]?.url,
                url: track.external_urls.spotify,
                duration_ms: track.duration_ms,
                recent: []
            };

            // Update history from recent too (upsert per track)
            await ActivityHistorySpotify.findOneAndUpdate(
                { userId, title: result.title, artist: result.artist },
                { 
                    albumArt: result.albumArt, 
                    url: result.url,
                    updatedAt: new Date(result.playedAt)
                },
                { upsert: true }
            ).catch(() => {});

            // Fetch history list to return
            const historyList = await ActivityHistorySpotify.find({ userId }).sort({ updatedAt: -1 }).limit(5);
            result.recent = historyList.map(h => ({
                title: h.title,
                artist: h.artist,
                albumArt: h.albumArt,
                url: h.url,
                playedAt: h.updatedAt
            }));

            return res.json(result);
        }

        // FINAL FALLBACK: Check internal history
        const historyList = await ActivityHistorySpotify.find({ userId }).sort({ updatedAt: -1 }).limit(5);
        if (historyList.length > 0) {
            // Note: Returning as an array for the frontend to handle multiple history items
            // However, the frontend currently expects a single object if it's not Steam.
            // Let's keep it compatible but return the latest one as the main object, 
            // and maybe the frontend can handle the rest later.
            const history = historyList[0];
            return res.json({
                isPlaying: false,
                isRecent: true,
                playedAt: history.updatedAt,
                title: history.title,
                artist: history.artist,
                albumArt: history.albumArt,
                url: history.url,
                recent: historyList.map(h => ({
                    title: h.title,
                    artist: h.artist,
                    albumArt: h.albumArt,
                    url: h.url,
                    playedAt: h.updatedAt
                }))
            });
        }

        res.json({ isPlaying: false });
    } catch (error) {
        const status = error.response?.status;
        const message =
            error.response?.data?.error?.message ||
            error.response?.data?.error_description ||
            error.response?.data?.error ||
            error.message;

        // Spotify may return 403 if the account doesn't have Premium.
        // Treat this as a valid "not playing" state so the UI can render.
        if (status === 403 && typeof message === 'string' && message.toLowerCase().includes('premium')) {
            return res.json({ isPlaying: false });
        }

        console.error('Now Playing error:', error.response?.data || error.message);
        res.status(500).json({ error: 'Failed to fetch now playing' });
    }
});

// Disconnect Endpoint
app.post('/disconnect/:userId', async (req, res) => {
    const { userId } = req.params;
    try {
        const result = await SpotifyToken.deleteOne({ userId });
        if (result.deletedCount === 0) {
            return res.status(404).json({ error: 'No connection found' });
        }
        res.json({ success: true });
    } catch (error) {
        console.error('Disconnect error:', error.message);
        res.status(500).json({ error: 'Failed to disconnect' });
    }
});

// Status Check Endpoint
app.get('/status/:userId', async (req, res) => {
    const { userId } = req.params;
    try {
        const tokenDoc = await SpotifyToken.findOne({ userId });
        res.json({ connected: !!tokenDoc });
    } catch (error) {
        res.status(500).json({ error: 'Failed to check status' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Spotify microservice running on port ${PORT}`));
