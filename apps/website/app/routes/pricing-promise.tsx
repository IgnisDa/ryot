import { Link } from "react-router";
import { $path } from "safe-routes";
import { withFragment } from "ufo";

export const meta = () => {
	return [{ title: "Pricing promise | Ryot" }];
};

export default function Page() {
	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Our pricing promise</h1>
					<p className="lede">If your subscription stays active, your price never goes up.</p>
				</div>
				<div className="prose">
					<p>
						Subscribe today and you keep the rate you signed up at, for as long as your subscription
						stays active. That applies to every future price change. We don't move existing
						customers onto new pricing.
					</p>
					<p>Buy a lifetime license and it's yours permanently. It doesn't renew or expire.</p>
					<p>
						One boundary, stated now so it isn't a surprise later: if your subscription lapses and
						you resubscribe, you return at the current price. Your old rate goes with the old
						subscription. If a payment fails,{" "}
						<Link to={$path("/support")}>open a support ticket</Link> and we'll keep your rate.
					</p>
					<p>
						We'd rather charge new customers more than break a deal with the people who backed us
						first.
					</p>
					<p>
						<Link className="btn btn-secondary" to={withFragment($path("/"), "pricing")}>
							See current prices
						</Link>
					</p>
				</div>
			</div>
		</section>
	);
}
