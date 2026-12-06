import { Link } from "react-router";
import { $path } from "safe-routes";

import { discordUrl, githubUrl } from "~/lib/general";

export const ContactSection = () => (
	<aside id="contact" className="contact" aria-labelledby="contact-title">
		<h3 id="contact-title">Something else?</h3>
		<p className="small">
			Billing, bugs or a plugin idea. Open a support ticket and the person who builds Ryot replies
			on ryot.io. We'll email you when there's an answer.
		</p>
		<Link to={$path("/support")} className="btn btn-ink">
			Open a support ticket
		</Link>
		<p className="small">
			Or ask in <a href={discordUrl}>Discord</a>, or open an issue on <a href={githubUrl}>GitHub</a>
			.
		</p>
	</aside>
);
