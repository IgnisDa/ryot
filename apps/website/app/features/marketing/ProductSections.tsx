import { CardStack, IndexCard } from "~/components/IndexCard";
import { ProTag } from "~/components/ProTag";

import { restaurantEntry } from "./CatalogueDrawer";

const pluginSource = ` restaurants = definePlugin({
  metadata: {
    packageId: "me/restaurants",
    name: "Restaurants",
  },
  entitySchemas: [{
    slug: "restaurant",
    name: "Restaurant",
    propertiesSchema: { fields: {
      ordered:    stringArrayField("Ordered"),
      orderAgain: stringArrayField("Order again"),
      skip:       stringArrayField("Skip"),
      rating:     integerField("Rating"),
    } },
    eventSchemas: [visit],
  }],
  `;

const pluginComment = "// views, imports, calendar dates…";

export const MediaSection = () => (
	<section id="media" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Films, shows, books, games and music</h2>
				<p className="lede">
					Add a title from 18 sources, including TMDB, TVDB, IGDB, AniList, MyAnimeList, Open
					Library, Hardcover and Audible. Ryot remembers where you are in every show and book, lists
					what airs next and tells you on release day.
				</p>
			</div>
			<figure className="shot">
				<img
					width={1888}
					height={1180}
					loading="lazy"
					src="/screenshots/media-home.jpg"
					alt="The Media home screen with titles in progress, an upcoming episode and the backlog"
				/>
				<figcaption>
					The Media home screen: what you're partway through, what airs next and what's waiting in
					your backlog.
				</figcaption>
			</figure>
			<div className="row-84">
				<figure className="shot">
					<img
						width={2000}
						height={1250}
						loading="lazy"
						src="/screenshots/movies.jpg"
						alt="All Movies, a grid of posters with year, runtime and status"
					/>
					<figcaption>
						All Movies, with each film's year, runtime and whether you've finished it.
					</figcaption>
				</figure>
				<figure className="phone">
					<img
						width={780}
						height={1688}
						loading="lazy"
						src="/screenshots/phone-show.jpg"
						alt="Percy Jackson and the Olympians on iPhone: 16 of 20 episodes complete and monitoring on"
					/>
					<figcaption>
						A show on iPhone, with your progress and the next episode to mark.
					</figcaption>
				</figure>
			</div>
			<ul className="facts">
				<li>Anime, manga, comics, audiobooks, podcasts and visual novels too.</li>
				<li>Rate out of 100, out of 10, in stars or with faces.</li>
				<li>Add your own entries when no source has them.</li>
			</ul>
		</div>
	</section>
);

export const FitnessSection = () => (
	<section id="fitness" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Workouts, exercises and measurements</h2>
				<p className="lede">
					Log sets as you train, with a rest timer between them, then repeat a session or start from
					a template. Ryot marks personal bests as they happen and shows which muscles you haven't
					trained lately.
				</p>
			</div>
			<div className="row-84">
				<figure className="shot">
					<img
						width={1800}
						height={1396}
						loading="lazy"
						src="/screenshots/exercise.jpg"
						alt="Incline Dumbbell Press: 183 sessions, 872 sets, 13,981 reps and 538,605 kg of total volume"
					/>
					<figcaption>
						Incline Dumbbell Press: 183 sessions and 538,605 kg since December 2021.
					</figcaption>
				</figure>
				<figure className="phone">
					<img
						width={780}
						height={1688}
						loading="lazy"
						src="/screenshots/phone-workout.jpg"
						alt="The Legs workout on iPhone: 52 minutes 41 seconds, 4,800 kg volume, 10 sets"
					/>
					<figcaption>
						A finished workout on iPhone. While you train, it stays on the Lock Screen.
					</figcaption>
				</figure>
			</div>
			<ul className="facts">
				<li>800+ exercises included, plus any you add.</li>
				<li>Body measurements with metrics you define.</li>
				<li>Imports from Hevy, Strong and openScale.</li>
			</ul>
		</div>
	</section>
);

export const PluginsSection = () => (
	<section id="plugins" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Add whatever Ryot doesn't track yet</h2>
				<p className="lede">
					Media and Fitness are plugins. A plugin describes a new kind of thing and its fields, and
					Ryot gives it search, collections, history, the calendar and sharing. Build one with the
					Ryot CLI and install it on your account. <ProTag />
				</p>
			</div>
			<div className="build">
				<figure>
					<pre className="code">
						<b>export const</b>
						{pluginSource}
						<span className="c">{pluginComment}</span>
						{"\n});"}
					</pre>
					<figcaption>An abridged plugin and an entry made with it.</figcaption>
				</figure>
				<CardStack variant="plugin-card">
					<IndexCard
						label="Restaurant entry"
						call={restaurantEntry.call}
						kind={restaurantEntry.kind}
						rows={restaurantEntry.rows}
						title={restaurantEntry.title}
					/>
				</CardStack>
			</div>
			<div className="more">
				<figure className="shot">
					<img
						width={1600}
						height={1241}
						loading="lazy"
						src="/screenshots/calendar.jpg"
						alt="Calendar for November with Push, Pull and Legs workouts alongside show episodes"
					/>
					<figcaption>
						One calendar for everything with a date. Here, workouts and show episodes sit side by
						side.
					</figcaption>
				</figure>
				<div className="blocks">
					<div>
						<h3>
							Pages <ProTag />
						</h3>
						<p>
							Write your own screens in TSX over your data, preview them and pin them to your
							sidebar. Ryo can write them for you.
						</p>
					</div>
					<div>
						<h3>Collections and saved views</h3>
						<p>
							Put anything with anything in a collection, give it fields of your own, and save the
							filtered views you check often.
						</p>
					</div>
					<div>
						<h3>
							Sharing <ProTag />
						</h3>
						<p>
							Share a collection, view or page as a read-only link, live or frozen, without sharing
							your account.
						</p>
					</div>
				</div>
			</div>
		</div>
	</section>
);
