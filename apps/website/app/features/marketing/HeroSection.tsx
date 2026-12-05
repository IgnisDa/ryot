import { Link } from "react-router";

import { demoUrl, startUrl } from "~/lib/general";

import { CatalogueDrawer } from "./CatalogueDrawer";

export const HeroSection = () => (
	<section className="hero">
		<div className="wrap hero-grid">
			<div className="hero-copy">
				<h1>Keep track of everything you watch, read, play and lift.</h1>
				<p className="lede">
					Ryot keeps your films, shows, books, games, music and workouts in one library, each with
					its own details and history. Plugins add anything else you want to keep. Run it on your
					own server, or let us host it.
				</p>
				<div className="ctas">
					<Link to={startUrl} className="btn btn-card">
						Start free trial
					</Link>
					<a href={demoUrl}>Try the demo</a>
				</div>
				<p className="small">Free to self-host. Apps for iPhone and Android.</p>
			</div>
			<CatalogueDrawer />
		</div>
	</section>
);
