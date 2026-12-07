import { useEffect, useState } from "react";
import { Link } from "react-router";

import { installGuideUrl, startUrl } from "~/lib/general";

const toastDurationMs = 3000;

const composeExcerpt = `ryot:
  image: ignisda/ryot:v11
  ports: ["8000:8000"]
  environment:
    - DATABASE_URL=postgres://…
    - FRONTEND_URL=https://ryot.example.com`;

export const HistorySection = () => (
	<section id="history" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Bring your history with you</h2>
			</div>
			<div className="cols">
				<div>
					<h3>Import from</h3>
					<p>
						Trakt, Goodreads, StoryGraph, Hardcover, MyAnimeList, AniList, IMDb, Netflix, Plex,
						Jellyfin, Audiobookshelf, Spotify, Hevy, Strong, openScale, IGDB, Grouvee, MediaTracker,
						Movary and Watcharr.
					</p>
				</div>
				<div>
					<h3>Keep in sync with</h3>
					<p>
						Jellyfin, Plex, Emby, Kodi, Audiobookshelf, Komga, AniList, Spotify, YouTube Music,
						Radarr, Sonarr and the Ryot browser extension. Some of these need Pro.
					</p>
				</div>
				<div>
					<h3>Get notified on</h3>
					<p>
						Discord, Telegram, ntfy, Gotify, Pushover, Pushbullet, Pushsafer, Apprise or email, for
						new episodes, release days and reminders you set on anything.
					</p>
				</div>
			</div>
		</div>
	</section>
);

export const HostingSection = () => {
	const [toast, setToast] = useState<{ readonly message: string }>();

	useEffect(() => {
		if (!toast) {
			return undefined;
		}
		const timer = setTimeout(() => setToast(undefined), toastDurationMs);
		return () => clearTimeout(timer);
	}, [toast]);

	return (
		<section id="hosting" className="sec">
			<div className="wrap">
				<div className="intro">
					<h2>Your server or ours</h2>
				</div>
				<div className="cols run">
					<div>
						<h3>On your server</h3>
						<p>
							Free for as long as you like. Docker on amd64 or arm64, with PostgreSQL 15 or later.
							Add a Pro key whenever you want the extras.
						</p>
						<pre className="code">{composeExcerpt}</pre>
						<p>
							<a href={installGuideUrl}>Read the install guide</a>
						</p>
					</div>
					<div>
						<h3>On Ryot Cloud</h3>
						<p>
							We host it, update it and back it up. Every Pro feature is included, and every plan
							starts with a free trial. Move to your own server whenever you like by restoring a
							backup there.
						</p>
						<p>
							<Link to={startUrl} className="btn btn-ink">
								Start free trial
							</Link>
						</p>
					</div>
					<div>
						<h3>On your phone</h3>
						<p>
							Apps for iPhone (iOS 15 or later) and Android, plus the web app in any browser. Sign
							in to Ryot Cloud or to your own server.
						</p>
						<div className="stores">
							<button
								type="button"
								className="btn btn-line"
								onClick={() => setToast({ message: "The iPhone app is coming soon." })}
							>
								App Store
							</button>
							<button
								type="button"
								className="btn btn-line"
								onClick={() => setToast({ message: "The Android app is coming soon." })}
							>
								Google Play
							</button>
						</div>
					</div>
				</div>
			</div>
			<div role="status" className="toast-region">
				{toast && <p className="toast">{toast.message}</p>}
			</div>
		</section>
	);
};
