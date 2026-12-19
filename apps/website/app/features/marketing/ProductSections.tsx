import { mediaSearchSources } from "@ryot-io/product-facts/sources";

import { ProTag } from "~/components/ProTag";

const pluginSource = `export default definePlugin({
  metadata: {
    version: "0.1.0",
    icon: "dices",
    packageId: PLUGIN_PACKAGE_ID,
    name: catalogMessage("plugin.name"),
    description: catalogMessage("plugin.description"),
  },
  entitySchemas: [{
    slug: "board-game",
    icon: "dices",
    name: catalogMessage("entity-schema.board-game.name"),
    eventSchemas: [{
      slug: "played",
      propertiesSchema: { fields: {} },
      name: catalogMessage("event-schema.played.name"),
    }],
    propertiesSchema: { fields: {
      players: integerField(catalogMessage("property.players"), "Most players"),
      mechanics: stringArrayField(catalogMessage("property.mechanics"), "Game mechanics"),
    } },
  }],
  // search sources, imports, screens…
});`;

const Shot = (props: { alt: string; src: string }) => (
	<figure className="shot">
		<img width={2940} height={1912} loading="lazy" src={props.src} alt={props.alt} />
	</figure>
);

export const MediaSection = () => (
	<section id="media" className="sec">
		<div className="wrap feature">
			<Shot
				src="/screenshots/movies.jpg"
				alt="Movies as a grid of posters, each with its year, runtime and whether it's finished"
			/>
			<div className="copy">
				<h2>Movies, shows, books, games and music</h2>
				<p>
					Find a title among {mediaSearchSources.length} sources and add it to your library. Ryot
					remembers where you are in every show and book, lists what airs next and tells you on
					release day.
				</p>
				<p className="small">
					Anime, manga, comics, audiobooks, podcasts and visual novels too. Can’t find something?
					Add it yourself. Rate out of 100, out of 10, in stars or with faces.
				</p>
			</div>
		</div>
	</section>
);

export const FitnessSection = () => (
	<section id="fitness" className="sec">
		<div className="wrap feature feature-flip">
			<Shot
				src="/screenshots/exercise.jpg"
				alt="An exercise with its personal bests, a chart of the heaviest weight per month and its recent sessions"
			/>
			<div className="copy">
				<h2>Workouts, exercises and measurements</h2>
				<p>
					Log sets as you train, with a rest timer between them, then repeat a session or start from
					a template. Ryot marks personal bests as they happen and shows which muscles you haven't
					trained lately.
				</p>
				<p className="small">
					More than 800 exercises are included, and you can add your own. Log body measurements too,
					and choose which ones you track.
				</p>
			</div>
		</div>
	</section>
);

export const TrackersSection = () => (
	<section id="trackers" className="sec">
		<div className="wrap feature">
			<Shot
				src="/screenshots/tracker.jpg"
				alt="A Restaurants tracker with a visit to Marigold Dumpling House: the dishes ordered, the one to order again and a rating of 4 out of 5"
			/>
			<div className="copy">
				<h2>Track anything else</h2>
				<p>
					Create a tracker for whatever Ryot doesn't follow yet, such as restaurants you've tried or
					plants you water. Choose what you note each time, then log it from Home.
				</p>
				<p className="small">
					Hide questions you rarely answer, require the ones that matter, or keep a quick shortcut
					with fewer of them. No code needed.
				</p>
			</div>
		</div>
	</section>
);

export const LibrarySection = () => (
	<section id="library" className="sec">
		<div className="wrap feature feature-flip">
			<Shot
				src="/screenshots/calendar.jpg"
				alt="A month on the calendar with finished workouts and new show episodes on the same days"
			/>
			<div className="copy">
				<h2>One calendar for everything with a date</h2>
				<p>
					New episodes, release days and the workouts you finished share one calendar. Make your own
					lists, such as comfort movies or leg day exercises, and see your activity over time in
					Analytics.
				</p>
				<p className="small">
					Search, filter and sort any list. Choose which pages appear in your menu, and in what
					order.
				</p>
			</div>
		</div>
	</section>
);

export const SharingSection = () => (
	<section id="sharing" className="sec">
		<div className="wrap feature">
			<figure className="shot">
				<img
					width={1280}
					height={720}
					loading="lazy"
					src="/screenshots/shared-page.png"
					alt="A shared reading list with six books, publication years and a suggestion for where to start"
				/>
			</figure>
			<div className="copy">
				<h2>Send a reading list to a friend</h2>
				<p>
					Pick a collection, check what your friend will see, then send a link. Anyone with the link
					can open it without an account. Sharing a collection leaves out your ratings and activity.
				</p>
				<p className="small">
					Share one page at a time for free. With Pro, add a review, include a workout routine or
					choose which collections update automatically.
				</p>
			</div>
		</div>
	</section>
);

export const PluginsSection = () => (
	<section id="plugins" className="sec">
		<div className="wrap build">
			<div className="copy">
				<h2>
					Add new features with plugins <ProTag />
				</h2>
				<p>
					Plugins teach Ryot new tricks, from a dashboard of your recent activity to a whole new
					hobby with its own search and screens. Media and Fitness are plugins too.
				</p>
				<p className="small">
					Describe what you want and Ryo builds it, and you can try it before you switch it on. If
					you write code, you can build your own.
				</p>
			</div>
			<pre
				tabIndex={0}
				role="region"
				className="code"
				aria-label="Part of a plugin for board games"
			>
				{pluginSource}
			</pre>
		</div>
	</section>
);
