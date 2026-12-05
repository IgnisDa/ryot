import { Link } from "react-router";
import { $path } from "safe-routes";
import { withFragment } from "ufo";

import { CardStack, IndexCard } from "~/components/IndexCard";

export const meta = () => {
	return [{ title: "Pricing promise | Ryot" }];
};

export default function Page() {
	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Our pricing promise</h1>
					<p className="lede">Ryot's prices will go up over time. Yours won't.</p>
				</div>
				<div className="split">
					<div className="prose">
						<p>
							Subscribe today and you keep the rate you signed up at, for as long as your
							subscription stays active. That applies to every future price change. We don't move
							existing customers onto new pricing.
						</p>
						<p>
							Buy a lifetime license and it's yours permanently. No renewal, no expiry, no
							reconsidering.
						</p>
						<p>
							One boundary, stated now so it isn't a surprise later: if your subscription lapses and
							you resubscribe, you return at the current price. Your old rate goes with the old
							subscription. If a payment fails, email us - we'll fix it and keep your rate. That's
							not a loophole we're looking to use.
						</p>
						<p>
							We'd rather charge new customers more than break a deal with the people who backed us
							first.
						</p>
						<p>
							<Link className="btn btn-ink" to={withFragment($path("/"), "pricing")}>
								See current prices
							</Link>
						</p>
					</div>
					<CardStack variant="on-page">
						<IndexCard
							title="In short"
							call={"338.52\nPRI"}
							kind="Pricing promise"
							label="The pricing promise in short"
							rows={[
								["Active plan", "Keeps its rate through every price change"],
								["Lifetime key", "Yours for good"],
								["Plan lapses", "You come back at the current price"],
								["Payment fails", "Email us and we'll keep your rate"],
							]}
						/>
					</CardStack>
				</div>
			</div>
		</section>
	);
}
