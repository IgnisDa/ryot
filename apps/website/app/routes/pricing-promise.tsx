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
						If your subscription lapses and you resubscribe, you pay the current price. If a payment
						fails, <Link to={$path("/support")}>open a support ticket</Link> and we'll keep your
						rate.
					</p>
					<p>A lifetime license doesn't renew or expire.</p>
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
