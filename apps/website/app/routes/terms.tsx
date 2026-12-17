import { Link } from "react-router";
import { $path } from "safe-routes";

import { contactEmail } from "~/lib/general";

export const meta = () => {
	return [{ title: "Terms of service | Ryot" }];
};

const sections = [
	{ id: "introduction", title: "Introduction" },
	{ id: "contact", title: "Contact information" },
	{ id: "eligibility", title: "User eligibility" },
	{ id: "accounts", title: "User accounts and Pro key" },
	{ id: "payments", title: "Subscription and payments" },
	{ id: "conduct", title: "User conduct" },
	{ id: "content", title: "Content ownership" },
	{ id: "privacy", title: "Data privacy" },
	{ id: "disputes", title: "Dispute resolution" },
	{ id: "changes", title: "Changes to terms" },
	{ id: "termination", title: "Termination" },
	{ id: "refunds", title: "Cancellation and refunds" },
];

const Heading = (props: { id: string }) => {
	const index = sections.findIndex((section) => section.id === props.id);
	return (
		<h2 id={props.id}>
			{index + 1}. {sections[index].title}
		</h2>
	);
};

const ContactLink = () => <a href={`mailto:${contactEmail}`}>{contactEmail}</a>;

const SupportLink = () => <Link to={$path("/support")}>opening a support ticket</Link>;

export default function Page() {
	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Terms of service</h1>
					<p className="lede">
						Read these terms carefully before using Ryot. By accessing or using our service, you
						agree to be bound by these terms and conditions.
					</p>
				</div>
				<div className="doc">
					<nav className="toc" aria-label="Contents">
						<b>Contents</b>
						{sections.map((section) => (
							<a key={section.id} href={`#${section.id}`}>
								{section.title}
							</a>
						))}
					</nav>
					<div className="prose">
						<Heading id="introduction" />
						<p>
							These Terms of Service ("Terms") govern your use of the Ryot software ("Service"). By
							accessing or using the Service, you agree to be bound by these Terms.
						</p>
						<Heading id="contact" />
						<p>
							For support, reach us by <SupportLink />. For legal notices, contact us at{" "}
							<ContactLink />.
						</p>
						<Heading id="eligibility" />
						<p>
							The Service is not directed to children. You may use the Service only if you are at
							least 13 years old (or 16 where required by local law). By using the Service, you
							represent that you meet the minimum age requirement and have the capacity to enter
							into these Terms.
						</p>
						<Heading id="accounts" />
						<p>
							Ryot is source available under the Elastic License 2.0. Individuals and companies may
							self-host the Community version on their own infrastructure in accordance with that
							license. Offering Ryot to third parties as a hosted or managed service requires
							separate written authorization. A valid Pro key is required to access Pro features.
							Users must secure their Pro keys and use them in accordance with these Terms and the
							software license.
						</p>
						<Heading id="payments" />
						<p>
							The Service offers monthly and yearly subscription plans, as well as one-time lifetime
							licenses. Subscription payments recur on a monthly or yearly basis, while lifetime
							licenses require a one-time payment and do not renew. Payments for monthly and yearly
							subscription plans must be made on time to maintain access to the Pro features.
							Failure to pay on time for either subscription plan may result in the revocation of
							your Pro key and the deactivation of your server. These late-payment consequences do
							not apply to lifetime licenses.
						</p>
						<Heading id="conduct" />
						<p>
							Users must use the Service in a lawful and respectful manner. Any misuse of the
							Service, including but not limited to distributing illegal content, harassing other
							users, or attempting to breach the security of the Service, is prohibited.
						</p>
						<Heading id="content" />
						<p>
							All content uploaded by users remains their property. By using the Service, users
							grant Ryot a limited, non-exclusive license to use, store, and display this content
							solely to provide the Service. Users must have the necessary rights to any content
							they upload.
						</p>
						<Heading id="privacy" />
						<p>
							Our <Link to={$path("/privacy")}>privacy policy</Link> explains how Ryot Cloud and
							self-hosted servers handle your data, which external services receive it and how to
							export or delete your account.
						</p>
						<p>
							App usage statistics are optional. You can decline or stop sharing in Settings →
							Account without losing any features. We use cookie-free analytics on public marketing
							pages.
						</p>
						<p>
							If we make material changes to these privacy practices, we will notify you by email or
							through the service.
						</p>
						<Heading id="disputes" />
						<p>
							Any disputes arising from or relating to these Terms will be resolved through binding
							arbitration in accordance with the rules of the Indian Arbitration and Conciliation
							Act, 1996.
						</p>
						<Heading id="changes" />
						<p>
							Ryot reserves the right to update these Terms at any time. Users will be notified of
							any changes via email or through the Service. Continued use of the Service after such
							changes will constitute acceptance of the new Terms.
						</p>
						<Heading id="termination" />
						<p>
							Ryot reserves the right to revoke your Pro key and deactivate your server if
							subscription payments are not made on time. This action will prevent your server from
							starting up and accessing Pro features.
						</p>
						<Heading id="refunds" />
						<p>
							Users may cancel their subscription at any time from their{" "}
							<Link to={$path("/me")}>account page</Link>. Refund requests may be made in accordance
							with the eligibility periods below by <SupportLink />. Refunds will be processed in
							accordance with Indian laws and regulations.
						</p>
						<h3>Refund eligibility</h3>
						<ul>
							<li>Monthly subscriptions: Full refund if canceled within the first 14 days</li>
							<li>Yearly subscriptions: Full refund if canceled within the first 30 days</li>
							<li>
								Lifetime licenses: Full refund if requested within 30 days of the one-time purchase,
								without discretionary approval
							</li>
							<li>After these periods, refunds will not be provided</li>
						</ul>
						<p className="closing-note">
							<span className="lead-in">
								By using Ryot, you acknowledge that you have read, understood, and agree to these
								Terms of Service.
							</span>{" "}
							If you do not agree to these Terms, do not use the Service.
						</p>
					</div>
				</div>
			</div>
		</section>
	);
}
