import { proFeatureGroups, type ProFeaturePart } from "@ryot-io/product-facts/pro";
import { useState } from "react";
import { Link } from "react-router";
import { $path } from "safe-routes";

import type { TPlanTypes, TProductTypes } from "~/drizzle/schema.server";
import type { ConfigData } from "~/lib/config";
import { installGuideUrl, startUrl } from "~/lib/general";

import type { PaymentPrice } from "./catalog";

type PriceListProps = {
	isLoggedIn: boolean;
	checkoutStatus?: string;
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
		return (
			<>
				Hosting, backups and every Pro feature.
				{price.trial ? <> {price.trial}-day free trial.</> : null}
			</>
		);
	}
	if (price.name === "free") {
		return "Run Ryot on your own server, without Pro features.";
	}
	if (price.name === "lifetime") {
		return "A Pro key that never expires.";
	}
	return "A Pro key for your server.";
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
		const className = price.name === "yearly" ? "btn btn-primary" : "btn btn-secondary";
		const { priceId } = price;
		const label = <>Choose {planLabels[price.name].toLowerCase()}</>;
		if (props.onChoose && priceId) {
			const { onChoose } = props;
			return (
				<button
					type="button"
					className={className}
					disabled={props.checkoutDisabled}
					onClick={() => onChoose(priceId, product.type, price.name)}
				>
					{label}
				</button>
			);
		}
		if (price.linkToGithub) {
			return (
				<a href={installGuideUrl} className="btn btn-secondary">
					Install guide
				</a>
			);
		}
		return (
			<Link className={className} to={props.isLoggedIn ? $path("/me") : startUrl}>
				{label}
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
			<div className="price-notes small">
				{props.checkoutStatus ? <p role="status">{props.checkoutStatus}</p> : null}
				<p>Prices are in US dollars, before tax.</p>
				<p>
					While your subscription stays active, your rate stays the same.{" "}
					<Link to={$path("/pricing-promise")}>Read the pricing promise</Link>
				</p>
			</div>
		</>
	);
}

const featurePartText = (part: ProFeaturePart) => {
	if (typeof part === "string") {
		return part;
	}
	return "control" in part ? part.control : part.name;
};

const renderFeaturePart = (part: ProFeaturePart) =>
	typeof part === "object" && "control" in part ? (
		<b key={part.control}>{part.control}</b>
	) : (
		featurePartText(part)
	);

export const PricingSection = (props: { configData?: ConfigData }) => (
	<section id="pricing" className="sec">
		<div className="wrap">
			<div className="intro">
				<h2>Pricing</h2>
				<p className="lede">
					Pro adds Ryo, your own plugins and more. Every Cloud plan includes it.
				</p>
			</div>
			{props.configData ? (
				<PriceList prices={props.configData.prices} isLoggedIn={props.configData.isLoggedIn} />
			) : (
				<p role="status" className="small loading">
					Loading prices…
				</p>
			)}
			<div className="compare">
				<h3>What Pro adds</h3>
				<div className="pro-groups">
					{proFeatureGroups.map((group) => (
						<div key={group.title}>
							<h4>{group.title}</h4>
							<ul>
								{group.features.map((feature) => (
									<li key={featurePartText(feature[0])}>{feature.map(renderFeaturePart)}</li>
								))}
							</ul>
						</div>
					))}
				</div>
			</div>
		</div>
	</section>
);
