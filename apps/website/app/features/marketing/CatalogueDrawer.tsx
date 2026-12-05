import { type KeyboardEvent, useRef, useState } from "react";

import { IndexCardHead, type IndexCardRow, IndexCardRows } from "~/components/IndexCard";

type CatalogueEntry = {
	tab: string;
	call: string;
	kind: string;
	title: string;
	rows: readonly IndexCardRow[];
};

export const restaurantEntry: CatalogueEntry = {
	tab: "Your own",
	call: "647.95\nMAR",
	title: "Marigold Dumpling House",
	kind: "Restaurant, from your plugin",
	rows: [
		["Visited", "Saturday 14 November 2026"],
		["Ordered", "Pork and chive dumplings, dan dan noodles"],
		["Order again", "The dumplings"],
		["Skip", "Dan dan noodles, too sweet"],
		["Rating", "4 out of 5"],
	],
};

const entries: readonly CatalogueEntry[] = [
	{
		tab: "Movies",
		call: "791.43\nHER",
		title: "Hereditary",
		kind: "Movie, from TMDB",
		rows: [
			["Released", "2018"],
			["Runtime", "2 hours 8 minutes"],
			["Genres", "Horror, mystery, thriller"],
			["TMDB score", "73 out of 100"],
			["Added", "19 August 2026"],
			["Finished", "29 October 2026"],
			["Collection", "Completed"],
		],
	},
	{
		tab: "Shows",
		call: "791.45\nPER",
		kind: "Show, from TMDB",
		title: "Percy Jackson and the Olympians",
		rows: [
			["Started", "2023, now in season 3"],
			["Watched", "16 of 20 aired episodes"],
			["Up next", "Season 3, episode 5, Friday"],
			["Watch on", "Disney+ or Hulu"],
			["Monitoring", "On, so new episodes reach you"],
			["Collections", "2"],
		],
	},
	{
		tab: "Books",
		call: "813.6\nKLU",
		kind: "Book, from Open Library",
		title: "The House in the Cerulean Sea",
		rows: [
			["Author", "T. J. Klune"],
			["Published", "2019"],
			["Length", "500 pages"],
			["Progress", "13%, around page 65"],
			["Monitoring", "On"],
			["Collections", "3"],
		],
	},
	{
		tab: "Games",
		call: "794.8\nWOL",
		kind: "Video game, from IGDB",
		title: "Wolfenstein II: The New Colossus",
		rows: [
			["Released", "2017"],
			["Genres", "Adventure, shooter"],
			["Main story", "16 hours 40 minutes"],
			["Completionist", "66 hours"],
			["Platforms", "PC, PlayStation 4, Xbox One, Switch"],
			["Status", "Complete"],
		],
	},
	{
		title: "Legs",
		tab: "Workouts",
		kind: "Workout",
		call: "613.71\nLEG",
		rows: [
			["Date", "Wednesday 4 November 2026"],
			["Time", "9:29 to 10:22, 52 minutes active"],
			["Volume", "4,800 kg over 10 sets, 220 reps"],
			["Exercises", "Stretching, pushups, stiff-legged deadlift, leg extension"],
			["Heaviest", "Leg extension, 30 kg × 40"],
			["Repeated", "From Legs on 28 October"],
		],
	},
	{
		tab: "Exercises",
		call: "613.713\nINC",
		title: "Incline Dumbbell Press",
		kind: "Exercise, from Free Exercise DB",
		rows: [
			["Muscles", "Chest, with shoulders and triceps"],
			["Equipment", "Dumbbells"],
			["Since", "23 December 2021"],
			["Sessions", "183"],
			["Sets", "872, 24 of them to failure"],
			["Volume", "13,981 reps, 538,605 kg"],
		],
	},
	restaurantEntry,
];

const tabKeyOffsets: Partial<Record<string, (active: number) => number>> = {
	Home: () => 0,
	End: () => entries.length - 1,
	ArrowLeft: (active) => active - 1,
	ArrowRight: (active) => active + 1,
};

export function CatalogueDrawer() {
	const [active, setActive] = useState(0);
	const [hasSwitched, setHasSwitched] = useState(false);
	const tabs = useRef<(null | HTMLButtonElement)[]>([]);
	const entry = entries[active];

	const select = (index: number) => {
		setActive(index);
		setHasSwitched(true);
	};

	const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
		const offset = tabKeyOffsets[event.key];
		if (!offset) {
			return;
		}
		event.preventDefault();
		const next = (offset(active) + entries.length) % entries.length;
		select(next);
		const tab = tabs.current[next];
		tab?.focus();
		tab?.scrollIntoView({ block: "nearest", inline: "nearest" });
	};

	return (
		<div className="drawer dealing">
			<div role="tablist" className="tabs" aria-label="Kinds of things Ryot tracks">
				{entries.map((item, index) => (
					<button
						role="tab"
						type="button"
						key={item.tab}
						className="tab"
						onKeyDown={onTabKeyDown}
						id={`catalogue-tab-${index}`}
						onClick={() => select(index)}
						aria-controls="catalogue-card"
						aria-selected={index === active}
						tabIndex={index === active ? 0 : -1}
						style={{ animationDelay: `${index * 55}ms` }}
						ref={(element) => {
							tabs.current[index] = element;
						}}
					>
						{item.tab}
					</button>
				))}
			</div>
			<div className="stack">
				<article
					tabIndex={0}
					key={entry.tab}
					role="tabpanel"
					id="catalogue-card"
					aria-labelledby={`catalogue-tab-${active}`}
					className={hasSwitched ? "card enter" : "card"}
				>
					<IndexCardHead call={entry.call} kind={entry.kind} title={entry.title} />
					<IndexCardRows rows={entry.rows} />
				</article>
			</div>
		</div>
	);
}
