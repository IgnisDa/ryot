import { useState } from "react";
import { Link } from "react-router";
import { $path } from "safe-routes";

import type { TPlanTypes, TProductTypes } from "~/drizzle/schema.server";
import type { ConfigData } from "~/lib/config";
import { installGuideUrl, startUrl } from "~/lib/general";

import type { PaymentPrice } from "./catalog";

type PriceListProps = {
	isLoggedIn: boolean;
	checkoutDisabled?: boolean;
	prices: ConfigData["prices"];
	onChoose?: (priceId: string, productType: TProductTypes, planType: TPlanTypes) => void;
};

export const productLabels: Record<TProductTypes, string> = {
	cloud: "Ryot Cloud",
	self_hosted: "Self-hosted",
};

export const planLabels: Record<TPlanTypes, string> = {
	free: "Free",
	yearly: "Yearly",
	monthly: "Monthly",
	lifetime: "Lifetime",
};

const planPeriods: Record<TPlanTypes, string> = {
	free: "",
	lifetime: "once",
	yearly: "a year",
	monthly: "a month",
};

const describePrice = (productType: TProductTypes, price: PaymentPrice) => {
	if (productType === "cloud") {
		const trial = price.trial ? ` ${price.trial}-day free trial.` : "";
		return `Hosting, backups and every Pro feature.${trial}`;
	}
	if (price.name === "free") {
		return "Run Ryot on your own server, without Pro features.";
	}
	if (price.name === "lifetime") {
		return "A Pro key that never expires.";
	}
	return "A Pro key for your server.";
};

const getPriceAction = (productType: TProductTypes, price: PaymentPrice) => {
	if (productType === "self_hosted") {
		return "Buy a key";
	}
	return price.trial ? "Start trial" : "Subscribe";
};

const getYearlySavings = (prices: readonly PaymentPrice[]) => {
	const monthly = prices.find((price) => price.name === "monthly")?.amount;
	const yearly = prices.find((price) => price.name === "yearly")?.amount;
	if (!monthly || !yearly) {
		return 0;
	}
	return Math.round(((monthly * 12 - yearly) / (monthly * 12)) * 100);
};

export function PriceList(props: PriceListProps) {
	const [productIndex, setProductIndex] = useState(0);
	const product = props.prices[productIndex];
	const yearlySavings = getYearlySavings(product.prices);

	const renderAction = (price: PaymentPrice) => {
		const className = price.name === "yearly" ? "btn btn-ink" : "btn btn-line";
		const { priceId } = price;
		if (props.onChoose && priceId) {
			const { onChoose } = props;
			return (
				<button
					type="button"
					className={className}
					disabled={props.checkoutDisabled}
					onClick={() => onChoose(priceId, product.type, price.name)}
				>
					Choose {planLabels[price.name].toLowerCase()}
				</button>
			);
		}
		if (price.linkToGithub) {
			return (
				<a href={installGuideUrl} className="btn btn-line">
					Install guide
				</a>
			);
		}
		return (
			<Link className={className} to={props.isLoggedIn ? $path("/me") : startUrl}>
				{getPriceAction(product.type, price)}
			</Link>
		);
	};

	return (
		<>
			<div role="group" className="seg" aria-label="Where Ryot runs">
				{props.prices.map((item, index) => (
					<button
						type="button"
						key={item.type}
						aria-pressed={index === productIndex}
						onClick={() => setProductIndex(index)}
					>
						{productLabels[item.type]}
					</button>
				))}
			</div>
			<div className="scroll">
				<table className="prices">
					<tbody>
						{product.prices.map((price) => (
							<tr key={price.name}>
								<td className="plan">{planLabels[price.name]}</td>
								<td className="amt">
									${price.amount ?? 0} <span>{planPeriods[price.name]}</span>
								</td>
								<td className="what">
									{describePrice(product.type, price)}
									{price.name === "yearly" && yearlySavings > 0 ? (
										<span className="save"> Saves {yearlySavings}% over monthly.</span>
									) : null}
								</td>
								<td className="act">{renderAction(price)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</>
	);
}

const proFeatures = [
	{ pro: "Any range", feature: "Analytics", free: "Last 7 and 30 days" },
	{ free: "One rule", feature: "Filters", pro: "Several rules, and dates" },
	{ feature: "Ryo, and connecting your own AI app over MCP" },
	{ feature: "Pages you write or Ryo writes" },
	{ feature: "Sharing collections, views and pages" },
	{ feature: "Installing your own plugins" },
	{ feature: "Recommendations and reordering collections" },
	{ feature: "Workout templates, set notes, photos and videos" },
	{
		feature: "Browser extension; AniList, Spotify and YouTube Music sync; Jellyfin watched status",
	},
];

export const PricingSection = (props: { configData?: ConfigData }) => (
	<section id="pricing" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Pricing</h2>
				<p className="lede">
					Self-hosting is free. Pro adds Ryo, Pages, sharing, your own plugins and more, and comes
					with every Cloud plan. Prices are in US dollars, before tax.
				</p>
			</div>
			{props.configData ? (
				<PriceList prices={props.configData.prices} isLoggedIn={props.configData.isLoggedIn} />
			) : (
				<p role="status" className="small loading">
					Loading prices…
				</p>
			)}
			<div className="promise">
				<h3>Prices will rise over time. Yours won't.</h3>
				<p>
					Keep your subscription active and you keep the rate you signed up at, through every future
					change. A lifetime key is yours for good.{" "}
					<Link to={$path("/pricing-promise")}>Read the pricing promise</Link>
				</p>
			</div>
			<div className="compare">
				<h3>What Pro adds</h3>
				<div className="scroll">
					<table className="cmp">
						<thead>
							<tr>
								<th scope="col">Feature</th>
								<th scope="col">Free</th>
								<th scope="col">Pro</th>
							</tr>
						</thead>
						<tbody>
							<tr>
								<td>Media, Fitness, imports, calendar, reminders, notifications and backups</td>
								<td>Included</td>
								<td>Included</td>
							</tr>
							{proFeatures.map((row) => (
								<tr key={row.feature}>
									<td>{row.feature}</td>
									<td className={row.free ? undefined : "no"}>{row.free ?? "Not included"}</td>
									<td>{row.pro ?? "Included"}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		</div>
	</section>
);
