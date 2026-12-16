import { composeFile } from "@ryot-io/product-facts/install";
import { importSources, integrations, notificationChannels } from "@ryot-io/product-facts/sources";

import { formatList, installGuideUrl } from "~/lib/general";

const syncedServices = [...new Set(integrations.map((integration) => integration.service))];

export const HistorySection = () => (
	<section id="history" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Bring your history with you</h2>
			</div>
			<dl className="lists">
				<div>
					<dt>Import from</dt>
					<dd>{formatList(importSources.map((source) => source.name))}</dd>
				</div>
				<div>
					<dt>Keep in sync with</dt>
					<dd>{formatList(syncedServices)}. Some of these need Ryot Pro.</dd>
				</div>
				<div>
					<dt>Get notified on</dt>
					<dd>
						{formatList(notificationChannels)}, for new episodes, release days and reminders you set
						on anything.
					</dd>
				</div>
			</dl>
		</div>
	</section>
);

export const HostingSection = () => (
	<section id="hosting" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Your server or ours</h2>
			</div>
			<div className="hosting">
				<div>
					<h3>On your server</h3>
					<p className="muted">
						Run it with Docker on amd64 or arm64, with PostgreSQL 15 or later. Add a Pro key
						whenever you want the extras.
					</p>
					<pre tabIndex={0} role="region" className="code" aria-label="docker-compose.yml">
						{composeFile}
					</pre>
					<p>
						<a href={installGuideUrl}>Read the install guide</a>
					</p>
				</div>
				<div className="stack">
					<div>
						<h3>On Ryot Cloud</h3>
						<p>
							We host it, update it and back it up, with every Pro feature included. Move to your
							own server whenever you like by restoring a backup there.
						</p>
					</div>
					<div>
						<h3>On your phone</h3>
						<p>
							iPhone and Android apps are coming soon. Until then, use Ryot in any browser, on Ryot
							Cloud or your own server.
						</p>
					</div>
				</div>
			</div>
		</div>
	</section>
);
