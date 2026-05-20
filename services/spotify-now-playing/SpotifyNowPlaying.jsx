import { createSignal, onMount, onCleanup, Show } from "solid-js";

export const SpotifyNowPlaying = (props) => {
  const [track, setTrack] = createSignal(null);
  const [progress, setProgress] = createSignal(0);
  const [error, setError] = createSignal(null);

  const fetchNowPlaying = async () => {
    try {
      const response = await fetch(`/api/spotify/nowplaying/${props.userId}`);
      if (!response.ok) throw new Error("Failed to fetch");
      const data = await response.json();
      if (data.isPlaying) {
        setTrack(data);
        setProgress(data.progress_ms);
      } else {
        setTrack(null);
        setProgress(0);
      }
    } catch (err) {
      console.error("Spotify fetch error:", err);
      setError("Could not load Spotify status");
    }
  };

  onMount(() => {
    fetchNowPlaying();
    const interval = setInterval(fetchNowPlaying, 30000); // Update every 30s

    // Smooth progress bar update
    const progressInterval = setInterval(() => {
      const t = track();
      if (t && t.duration_ms) {
        setProgress((prev) => Math.min(prev + 1000, t.duration_ms));
      }
    }, 1000);

    onCleanup(() => {
      clearInterval(interval);
      clearInterval(progressInterval);
    });
  });

  const formatTime = (ms) => {
    if (!ms) return "0:00";
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  return (
    <div class="spotify-now-playing-container w-full max-w-sm">
      <Show when={track()} fallback={<Show when={error()}><div class="error text-sm text-red-500">{error()}</div></Show>}>
        <div class="spotify-card flex items-center p-3 bg-zinc-50 dark:bg-zinc-900 rounded-lg shadow-md gap-4 border border-green-500/20">
          <img 
            src={track().albumArt} 
            alt={track().album} 
            class="w-16 h-16 rounded-md shadow-sm border border-black/5 dark:border-white/10"
          />
          <div class="flex-1 min-w-0">
            <div class="text-green-600 dark:text-green-500 text-[10px] font-bold flex items-center gap-1 uppercase tracking-wider mb-1">
              <svg class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.49 17.306c-.215.353-.674.464-1.027.249-2.846-1.738-6.429-2.13-10.648-1.168-.403.093-.813-.16-.905-.562-.092-.403.16-.814.562-.905 4.616-1.055 8.577-.61 11.768 1.34.353.215.464.674.25 1.027zm1.467-3.26c-.27.439-.844.58-1.282.31-3.256-2-8.22-2.584-12.07-1.415-.494.15-.1.15-.494-.15-.41-.58-.15-1.28-.41-1.28.31 4.394-1.334 9.878-.667 13.593 1.62.439.27.58.844.31 1.282zm.126-3.37c-3.903-2.318-10.334-2.532-14.072-1.397-.6.182-1.242-.164-1.424-.764-.182-.6.164-1.242.764-1.424 4.29-1.303 11.394-1.053 15.89 1.617.54.32.714 1.018.394 1.558-.32.54-1.018.714-1.558.394z"/>
              </svg>
              Currently Playing
            </div>
            <a 
              href={track().url} 
              target="_blank" 
              rel="noopener noreferrer" 
              class="block text-zinc-900 dark:text-white font-semibold text-sm truncate hover:text-green-600 dark:hover:text-green-400 transition-colors"
            >
              {track().title}
            </a>
            <div class="text-zinc-600 dark:text-zinc-400 text-xs truncate">
              by {track().artist}
            </div>
            <div class="mt-2 space-y-1">
              <div class="h-1.5 w-full bg-zinc-200 dark:bg-white/10 rounded-full overflow-hidden">
                <div
                  class="h-full bg-green-500 transition-all duration-1000 ease-linear"
                  style={{
                    width: track().duration_ms ? `${(progress() / track().duration_ms) * 100}%` : "0%",
                  }}
                />
              </div>
              <div class="flex justify-between text-[10px] text-zinc-500 dark:text-zinc-400 font-medium tracking-wide">
                <span>{formatTime(progress())}</span>
                <span>{formatTime(track().duration_ms)}</span>
              </div>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
};
