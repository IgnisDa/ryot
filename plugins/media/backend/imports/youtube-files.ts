const PLAYLIST_SUFFIX = "-videos.csv";

/** The files of a Google Takeout export of YouTube that an import reads. */
export const youtubeTakeoutFile = (fileName: string) => {
	switch (fileName) {
		case "subscriptions.csv":
			return { kind: "subscriptions" } as const;
		case "watch-history.json":
			return { kind: "history" } as const;
		case "watch-history.html":
			return { kind: "unreadable-history" } as const;
		default: {
			const name = fileName.endsWith(PLAYLIST_SUFFIX)
				? fileName.slice(0, -PLAYLIST_SUFFIX.length).trim()
				: "";
			return name ? ({ name, kind: "playlist" } as const) : null;
		}
	}
};
