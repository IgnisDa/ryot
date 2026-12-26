import { Fragment } from "react";
import { Link } from "react-router";
import { $path } from "safe-routes";

import { contactEmail } from "~/lib/general";

export const meta = () => [{ title: "Privacy policy | Ryot" }];

const sections = [
	{
		id: "storage",
		title: "Who holds your information",
		content: (
			<>
				<p>
					On Ryot Cloud, we store your account and sign-in information, settings and the records you
					add to run and secure your account. On a self-hosted server, the operator controls access,
					storage, backups and retention. Ask that operator about their practices. Your library
					isn’t copied to Ryot Cloud when you connect to a self-hosted server.
				</p>
				<p>
					Records can include health or fitness measurements, places, dates, notes and files.
					Uploads go to your server or its configured storage service. Files and photos can contain
					location metadata. Share only what you intend others to see. Your device also keeps
					sign-in details, cached data, drafts and pending uploads. Protect devices and exported
					files from unauthorized access.
				</p>
			</>
		),
	},
	{
		id: "services",
		title: "Services you connect",
		content: (
			<>
				<p>
					Sign-in providers, plugins, imports, integrations, notifications and searches may send
					credentials, search terms or relevant records to external services. These services handle
					information under their own policies. Review the services your operator or plugins use
					before adding sensitive information.
				</p>
				<p>
					After you allow sharing in Ryo, the configured AI service may receive messages,
					conversation history, attachments and data returned by tools. A gateway can forward these
					to another provider. Ask your operator about the provider and its retention practices.
					Analytics permission is separate from AI and plugin access. Stop sharing in Settings under
					Ryo. Preview screenshots require separate permission for each conversation. You can
					withdraw it in that chat.
				</p>
				<p>
					When you confirm a Ryo report, your device sends the reason and any explanation or excerpt
					directly to ryot.io for moderation. No sign-in is required. We receive your IP address for
					rate limiting and your browser may include your site’s origin. We don’t attach account
					details, chat history or screenshots. Remove private information from text you include. We
					delete report content after 90 days and keep aggregate counts.
				</p>
			</>
		),
	},
	{
		id: "statistics",
		title: "Optional app statistics",
		content: (
			<>
				<p>
					If you agree, your server counts activity across your devices and sends daily totals to
					the Umami service shown in the app. Docker defaults to Ryot’s service at umami.diptesh.me.
					A server operator can choose another recipient. Totals cover active accounts and
					installations, return visits, how a new account’s first week goes, platforms, releases,
					deployment type, screens and plugins opened, backups, how imports and integrations end and
					any country you choose.
				</p>
				<p>
					They also count which kinds of items you add, change or remove, where in the app you add
					them or how they arrive, and which action follows another on the same day. The kind of
					item is counted together with that place, but never with your country, platform or
					release. Names come from a fixed list of what Ryot’s own plugins track. Other plugins are
					grouped together.
				</p>
				<p>
					The report excludes account and installation identifiers, page addresses, titles, numbers,
					notes, dates, health measurements, search text, locations from your device and
					conversations. The recipient can see the server’s network address. On a small server,
					totals may reveal one person’s activity.
				</p>
				<p>
					Declining has no effect on features. In Settings → Account, you can stop sharing and erase
					pending contributions. The server keeps daily counts and your last counted action until
					reporting, and activity dates through the 90-day return calculation. We keep reported
					totals to compare usage over time. We can’t isolate your contribution in totals already
					sent.
				</p>
			</>
		),
	},
	{
		id: "website",
		title: "Website, purchases and support",
		content: (
			<>
				<p>
					We use necessary cookies for sign-in and account management. Public marketing pages send
					cookie-free page views to our Umami service, which receives network and browser
					information. Paddle or Polar processes payments. We keep your email, purchase references
					and subscription status to manage access and meet billing obligations. Our email provider
					delivers sign-in codes and receipts.
				</p>
				<p>
					Support tickets include your email, product, subject and messages. We send email
					notifications with a link to the conversation. We delete tickets 90 days after closure.
					Reopening a ticket restarts that period when you close it again. Keep passwords, access
					keys and private records out of requests.
				</p>
				<p>
					The Ryot team reviews reports about shared titles and plugins on Cloud. On a self-hosted
					server, your administrator reviews them. The server keeps the subject, reason and any
					details you submit while the report is open. Deleting your account removes the link to
					you. After 90 days from resolution or dismissal, only counts by category and outcome
					remain.
				</p>
			</>
		),
	},
	{
		id: "deletion",
		title: "Retention and deletion",
		content: (
			<>
				<p>
					We keep account data while providing the service. Export your records before deleting your
					account. In Settings → Account, choose Delete account. You can also{" "}
					<Link to={$path("/delete-account")}>request Cloud deletion online</Link>. For self-hosted
					accounts use your own server.
				</p>
				<p>
					Your device checks with your server for account deletion, even after sign-in expires. When
					the server confirms deletion, the app clears that account’s drafts, queued photos, plugin
					permissions and stored plugin data on the device.
				</p>
				<p>
					Cloud deletion revokes access and starts removal of live records and managed files. We
					delete Cloud tickets and contact form messages. If you have a self-hosted purchase
					history, we keep your website login and other tickets. Otherwise we remove both. We keep
					an encrypted address for up to 24 hours to retry the confirmation email. Recovery copies
					expire as backups rotate. We retain required billing records and information needed for
					other purchases. Deleting an account does not erase independent copies held by external
					services or files you exported.
				</p>
				<p>
					For access, correction, deletion or privacy questions, email{" "}
					<a href={`mailto:${contactEmail}`}>{contactEmail}</a>.
				</p>
			</>
		),
	},
];

export default function Privacy() {
	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<h1 className="page-title">Privacy policy</h1>
					<p className="lede">
						This policy covers the Ryot website, Ryot Cloud and the Ryot apps for web, Android and
						iOS. We don’t sell your data or use it for advertising.
					</p>
				</div>
				<div className="doc">
					<nav className="toc" aria-label="Contents">
						<b>Contents</b>
						{sections.map(({ id, title }) => (
							<a key={id} href={`#${id}`}>
								{title}
							</a>
						))}
					</nav>
					<article className="prose">
						{sections.map(({ id, title, content }) => (
							<Fragment key={id}>
								<h2 id={id}>{title}</h2>
								{content}
							</Fragment>
						))}
					</article>
				</div>
			</div>
		</section>
	);
}
