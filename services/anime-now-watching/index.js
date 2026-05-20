const mongoose = require('mongoose');

const animeHistorySchema = new mongoose.Schema({
    userId: { type: String, required: true },
    animeTitle: String,
    episode: String, // e.g. "3x5" or just "2"
    poster: String,
    url: String,
    progress: Number, // In seconds
    duration: Number, // In seconds
    updatedAt: { type: Date, default: Date.now }
}, { collection: 'activity_history_anime' });

// Index for efficient history fetching and upserting per anime
animeHistorySchema.index({ userId: 1, animeTitle: 1 }, { unique: true });
animeHistorySchema.index({ userId: 1, updatedAt: -1 });

const AnimeHistory = mongoose.model('AnimeHistory', animeHistorySchema);

const express = require('express');
const cors = require('cors');
const app = express();

app.use(cors());
app.use(express.json());

mongoose.connect(process.env.MONGODB_URI || 'mongodb://database:27017/revolt')
    .then(() => console.log('Connected to MongoDB'))
    .catch(err => console.error('MongoDB connection error:', err));

// Update Status (called by the frontend/extension when browsing animekai.to)
app.post('/update/:userId', async (req, res) => {
    const { userId } = req.params;
    const { title, episode, poster, url, progress, duration } = req.body;

    try {
        await AnimeHistory.findOneAndUpdate(
            { userId, animeTitle: title },
            {
                episode: episode,
                poster: poster,
                url: url,
                progress: progress,
                duration: duration,
                updatedAt: new Date()
            },
            { upsert: true }
        );
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: 'Failed to update status' });
    }
});

// Get Status
app.get('/watching/:userId', async (req, res) => {
    const { userId } = req.params;
    try {
        // Find history list
        const historyList = await AnimeHistory.find({ userId }).sort({ updatedAt: -1 }).limit(5);
        if (historyList.length === 0) return res.json({ isWatching: false });

        const latest = historyList[0];
        // If latest is older than 90 seconds, consider it "not watching" (history)
        const isStale = (Date.now() - Number(latest.updatedAt)) > 90 * 1000;
        
        if (isStale) {
            return res.json({
                isWatching: false,
                isRecent: true,
                updatedAt: latest.updatedAt,
                title: latest.animeTitle,
                episode: latest.episode,
                poster: latest.poster,
                url: latest.url,
                recent: historyList.map(h => ({
                    title: h.animeTitle,
                    episode: h.episode,
                    poster: h.poster,
                    url: h.url,
                    updatedAt: h.updatedAt
                }))
            });
        }

        // Active watching
        res.json({
            isWatching: true,
            title: latest.animeTitle,
            episode: latest.episode,
            poster: latest.poster,
            url: latest.url,
            progress: latest.progress,
            duration: latest.duration,
            recent: historyList.map(h => ({
                title: h.animeTitle,
                episode: h.episode,
                poster: h.poster,
                url: h.url,
                updatedAt: h.updatedAt
            }))
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch status' });
    }
});

const PORT = 3000;
app.listen(PORT, () => console.log(`Anime activity service running on port ${PORT}`));
