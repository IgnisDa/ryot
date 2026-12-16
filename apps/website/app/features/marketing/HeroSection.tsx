import { Link } from "react-router";

import { demoUrl, startUrl } from "~/lib/general";

export const HeroSection = () => (
	<section className="hero" data-surface="pine">
		<div className="wrap hero-grid">
			<div className="hero-copy">
				<h1>Keep track of everything you watch, read, play and lift.</h1>
				<p className="lede">
					Pick up a book where you left off, find your next episode or repeat last week’s workout.
					Keep your history on your own server or let us host it.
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
					alt="Home, with a book and a show to continue, pinned trackers, the last seven days at a glance and the next workout"
				/>
			</figure>
		</div>
	</section>
);
