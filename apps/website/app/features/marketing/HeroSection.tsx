import { Link } from "react-router";

import { demoUrl, startUrl } from "~/lib/general";

export const HeroSection = () => (
	<section className="hero" data-surface="pine">
		<div className="wrap hero-grid">
			<div className="hero-copy">
				<h1>Keep track of everything you watch, read, play and lift.</h1>
				<p className="lede">
					Movies, shows, books, workouts and anything else you follow, all in one place. Pick up
					where you left off, and ask Ryo, your assistant, about anything you’ve logged. We can host
					it for you, or you can run it yourself.
				</p>
				<div className="ctas">
					<Link to={startUrl} className="btn btn-primary">
						Start free trial
					</Link>
					<a href={demoUrl}>Try the demo</a>
				</div>
			</div>
			<figure className="hero-shot">
				<img
					width={2940}
					height={1912}
					fetchPriority="high"
					src="/screenshots/home.jpg"
					alt="Home, with a book, shows, an anime and a game to continue, pinned trackers, measurement shortcuts and the next workout"
				/>
			</figure>
		</div>
	</section>
);
