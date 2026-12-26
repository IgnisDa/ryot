import { ProTag } from "~/components/ProTag";
import { RyoMark } from "~/components/RyoMark";

export const RyoSection = () => (
	<section id="ryo" className="sec">
		<div className="wrap ryo">
			<div className="copy">
				<RyoMark label="Ryo" />
				<h2>
					Ask Ryo about your library <ProTag />
				</h2>
				<p>
					Ask what you finished, sort titles into collections or have Ryo build a plugin. Ryo asks
					before it changes anything.
				</p>
				<p className="small">
					You choose the AI behind Ryo, even one that runs on your own computer. You can also
					connect AI apps you already use, such as Claude or ChatGPT, and decide whether they can
					only read, must ask first or can make changes.
				</p>
			</div>
			<figure className="convo" aria-label="A conversation with Ryo">
				<p className="me">Which horror movies did I finish this year?</p>
				<div className="reply">
					<RyoMark />
					<p>
						You finished <b>Hereditary</b> on October 29 and <b>Annabelle</b> on October 31. Want
						them in a collection?
					</p>
				</div>
				<p className="me">Yes, call it Horror this year.</p>
				<div className="reply">
					<RyoMark />
					<p className="ask">
						<b>Create the collection “Horror this year” with these 2 movies?</b>
					</p>
				</div>
			</figure>
		</div>
	</section>
);
