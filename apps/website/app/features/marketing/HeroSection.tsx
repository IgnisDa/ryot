import { Link } from "react-router";

import { demoUrl, startUrl } from "~/lib/general";

export const HeroSection = () => (
	<section className="hero">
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
				<p className="small">Free to self-host. iPhone and Android apps are coming soon.</p>
			</div>
			<figure className="hero-shot">
				<img
					width={1888}
					height={1180}
					fetchPriority="high"
					src="/screenshots/media-home.jpg"
					alt="The Media home screen with titles in progress, an upcoming episode and the backlog"
				/>
			</figure>
		</div>
	</section>
);
