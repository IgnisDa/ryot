import { mediaSearchSources } from "@ryot-io/product-facts/sources";

import { ProTag } from "~/components/ProTag";
import { pluginGuideUrl } from "~/lib/general";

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
					release day. You can also track anime, manga, comics, audiobooks, podcasts, visual novels
					and videos.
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
					trained lately. More than 800 exercises are included, and you can add your own.
				</p>
			</div>
		</div>
	</section>
);

export const MoreSection = () => (
	<section id="more" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Trackers, lists, sharing and plugins</h2>
			</div>
			<div className="lists">
				<div id="trackers">
					<h3>Track anything else</h3>
					<p>
						Create a tracker for whatever Ryot doesn't follow yet, such as restaurants you've tried
						or plants you water. Choose what you note each time, then log it from Home. You don't
						need to write code.
					</p>
				</div>
				<div id="library">
					<h3>Calendar and lists</h3>
					<p>
						New episodes, release days and the workouts you finished share one calendar. Make your
						own lists, such as comfort movies or leg day exercises, and see your activity over time
						in Analytics.
					</p>
				</div>
				<div id="sharing">
					<h3>Share a list</h3>
					<p>
						Choose Share on any list, check the page and send the link. Anyone with it can open the
						page without an account. Your ratings, reviews and dates stay out unless you tick them.
						You can share one page at a time for free, and more with Pro. If you host Ryot yourself,
						visitors need to be able to reach your server.
					</p>
				</div>
				<div id="plugins">
					<h3>
						Plugins <ProTag />
					</h3>
					<p>
						Plugins add dashboards, item types, search sources and screens. Media and Fitness are
						plugins too. Describe what you want and Ryo builds it, or{" "}
						<a href={pluginGuideUrl}>write your own</a>.
					</p>
				</div>
			</div>
		</div>
	</section>
);
