import { useState } from "react";

import { ProTag } from "~/components/ProTag";

type PageDecision = "pending" | "created" | "declined";

const flamePath =
	"M62 8C70 28 100 46 100 76C100 99 82 114 60 114C38 114 20 99 20 76C20 50 50 36 62 8Z";

const RyoSprite = () => (
	<svg role="img" aria-label="Ryo" className="sprite" viewBox="0 0 120 132">
		<defs>
			<linearGradient x1="0" y1="0" x2="0" y2="1" id="ryo-flame">
				<stop offset="0" stopColor="#ffd166" />
				<stop offset=".48" stopColor="#ff922b" />
				<stop offset="1" stopColor="#f0590a" />
			</linearGradient>
		</defs>
		<ellipse ry="5" cx="60" rx="30" cy="125" opacity=".12" fill="currentColor" />
		<path d={flamePath} fill="url(#ryo-flame)" />
		<ellipse cx="60" cy="98" rx="26" ry="11" fill="#fff" opacity=".16" />
		<ellipse
			cx="38"
			cy="66"
			rx="5.5"
			ry="10.5"
			fill="#fff"
			opacity=".5"
			transform="rotate(-24 38 66)"
		/>
		<ellipse cx="41" cy="89" rx="5.6" ry="3.2" opacity=".45" fill="#ff5c8a" />
		<ellipse cx="79" cy="89" rx="5.6" ry="3.2" opacity=".45" fill="#ff5c8a" />
		<circle cx="48" cy="80" r="5.4" fill="#2a1606" />
		<circle cx="72" cy="80" r="5.4" fill="#2a1606" />
		<circle r="1.84" cx="46.1" cy="77.9" fill="#fff" />
		<circle r="1.84" cx="70.1" cy="77.9" fill="#fff" />
		<path
			fill="none"
			stroke="#2a1606"
			strokeWidth="2.8"
			strokeLinecap="round"
			d="M55 91Q60 96 65 91"
		/>
	</svg>
);

const RyoAvatar = () => (
	<svg aria-hidden="true" viewBox="0 0 120 132">
		<path d={flamePath} fill="url(#ryo-flame)" />
		<circle r="6" cx="48" cy="80" fill="#2a1606" />
		<circle r="6" cx="72" cy="80" fill="#2a1606" />
		<path
			fill="none"
			strokeWidth="3"
			stroke="#2a1606"
			strokeLinecap="round"
			d="M55 91Q60 96 65 91"
		/>
	</svg>
);

const PageApproval = () => {
	const [decision, setDecision] = useState<PageDecision>("pending");

	if (decision === "created") {
		return (
			<div role="status" className="ask">
				<b>Created “Horror this year”.</b>
				<p>It's in your sidebar under Pages.</p>
			</div>
		);
	}
	if (decision === "declined") {
		return (
			<div role="status" className="ask">
				<b>Nothing changed.</b>
				<p>Ask again whenever you want the page.</p>
			</div>
		);
	}
	return (
		<div className="ask">
			<b>Create the page “Horror this year” and add it to your sidebar?</b>
			<p>Nothing changes until you choose Create page.</p>
			<div className="ctas">
				<button type="button" className="btn btn-ink" onClick={() => setDecision("created")}>
					Create page
				</button>
				<button type="button" className="btn btn-line" onClick={() => setDecision("declined")}>
					Not now
				</button>
			</div>
		</div>
	);
};

export const RyoSection = () => (
	<section id="ryo" className="sec">
		<div className="wrap ryo">
			<div className="intro">
				<RyoSprite />
				<h2>Ask Ryo about your library</h2>
				<p className="lede">
					Ryo is the assistant inside Ryot. Ask a question about your data, have it tidy something
					up, or ask it to build a page. It shows each step and asks before it changes anything.
				</p>
				<p className="small">
					Ryo works with any OpenAI-compatible model, including local ones through Ollama. To use
					your own AI app instead, connect it over MCP with read-only, ask-first or full access.{" "}
					<ProTag />
				</p>
			</div>
			<figure>
				<div className="convo">
					<p className="me">Which horror films did I finish this year?</p>
					<div className="reply">
						<RyoAvatar />
						<div>
							<ul className="steps">
								<li>Searched your library for horror films</li>
								<li>Read your completions since 1 January</li>
							</ul>
							<p>
								Two: <b>Hereditary</b>, finished on 29 October, and <b>Annabelle</b>. Want a page
								that lists them with your ratings?
							</p>
						</div>
					</div>
					<p className="me">Yes, and put it in my sidebar.</p>
					<PageApproval />
				</div>
			</figure>
		</div>
	</section>
);
