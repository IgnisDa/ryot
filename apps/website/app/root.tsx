import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { type ReactNode, useState } from "react";
import {
	isRouteErrorResponse,
	Link,
	Links,
	type LinksFunction,
	Meta,
	type MetaFunction,
	Outlet,
	Scripts,
	ScrollRestoration,
	useLocation,
	useRouteLoaderData,
} from "react-router";
import { $path } from "safe-routes";
import { withFragment } from "ufo";

import { CardStack, IndexCard } from "~/components/IndexCard";

import type { Route } from "./+types/root";
import {
	demoUrl,
	discordUrl,
	docsUrl,
	githubUrl,
	installGuideUrl,
	queryClient,
	startUrl,
	useConfigData,
} from "./lib/general";

import stylesheet from "./app.css?url";

const productSections = [
	{ id: "media", label: "Media" },
	{ id: "fitness", label: "Fitness" },
	{ id: "plugins", label: "Plugins" },
	{ id: "ryo", label: "Ryo" },
	{ id: "pricing", label: "Pricing" },
];

const homeFragment = (id: string) => withFragment($path("/"), id);

export const meta: MetaFunction = () => {
	return [
		{ title: "Ryot | Track everything you watch, read, play and lift" },
		{
			name: "description",
			content:
				"Ryot keeps your films, shows, books, games, music and workouts in one library. Plugins add anything else you want to keep. Run it on your own server, or let us host it.",
		},
	];
};

export const links: LinksFunction = () => {
	return [
		{ href: stylesheet, rel: "stylesheet" },
		{ rel: "preconnect", href: "https://fonts.googleapis.com" },
		{ rel: "preconnect", crossOrigin: "anonymous", href: "https://fonts.gstatic.com" },
		{
			rel: "stylesheet",
			href: "https://fonts.googleapis.com/css2?family=Courier+Prime:wght@400;700&family=Sofia+Sans+Condensed:wght@700;800&family=Sofia+Sans:wght@400;500;600;700&display=swap",
		},
		{
			rel: "icon",
			sizes: "16x16",
			type: "image/png",
			href: "https://raw.githubusercontent.com/IgnisDa/ryot/main/packages/assets/favicon-16x16.png",
		},
		{
			rel: "icon",
			sizes: "32x32",
			type: "image/png",
			href: "https://raw.githubusercontent.com/IgnisDa/ryot/main/packages/assets/favicon-32x32.png",
		},
	];
};

export const loader = () => ({ copyrightYear: new Date().getFullYear() });

export default function App() {
	return <Outlet />;
}

export function Layout(props: { children: ReactNode }) {
	const rootData = useRouteLoaderData<typeof loader>("root");

	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<Meta />
				<Links />
				<script
					defer
					data-domains="ryot.io,www.ryot.io"
					src="https://umami.diptesh.me/script.js"
					data-website-id="65cf9bb3-381b-4ea4-b87d-b40a23a0204f"
				/>
			</head>
			<body>
				<QueryClientProvider client={queryClient}>
					<SiteHeader />
					<main>{props.children}</main>
					<SiteFooter copyrightYear={rootData?.copyrightYear} />
					<ReactQueryDevtools buttonPosition="bottom-right" />
				</QueryClientProvider>
				<ScrollRestoration />
				<Scripts />
			</body>
		</html>
	);
}

export function ErrorBoundary(props: Route.ErrorBoundaryProps) {
	const location = useLocation();

	if (isRouteErrorResponse(props.error) && props.error.status === 404) {
		return (
			<section className="page">
				<div className="wrap split">
					<div className="page-head">
						<h1 className="page-title">Page not found</h1>
						<p className="lede">
							There's nothing at this address. The link may be mistyped, or the page may have moved.
						</p>
						<div className="ctas">
							<Link to={$path("/")} className="btn btn-ink">
								Go to the homepage
							</Link>
							<a href={docsUrl}>Read the docs</a>
						</div>
					</div>
					<CardStack variant="on-page">
						<IndexCard
							call="404"
							label="Missing page"
							title={location.pathname}
							kind="Not in the catalogue"
							rows={[
								["Status", "No page at this address"],
								["Try", "The homepage, pricing or the docs"],
							]}
						/>
					</CardStack>
				</div>
			</section>
		);
	}

	const message =
		props.error instanceof Error ? props.error.message : "An unexpected error occurred.";

	return (
		<section className="page">
			<div className="wrap page-head">
				<h1 className="page-title">Something went wrong</h1>
				<p className="lede">{message}</p>
			</div>
		</section>
	);
}

function SiteFooter(props: { copyrightYear?: number }) {
	return (
		<footer className="site-footer">
			<div className="wrap">
				<div className="fgrid">
					<div>
						<Link to={$path("/")} className="brand">
							<span className="mark" aria-hidden="true" />
							Ryot
						</Link>
						<p className="small">Ryot stands for Roll Your Own Tracker, and is said like riot.</p>
					</div>
					<div>
						<h2>Product</h2>
						{productSections.map((section) => (
							<Link key={section.id} to={homeFragment(section.id)}>
								{section.label}
							</Link>
						))}
					</div>
					<div>
						<h2>Run it</h2>
						<a href={docsUrl}>Documentation</a>
						<a href={installGuideUrl}>Install guide</a>
						<a href={demoUrl}>Demo</a>
					</div>
					<div>
						<h2>Ryot</h2>
						<Link to={$path("/pricing-promise")}>Pricing promise</Link>
						<Link to={$path("/terms")}>Terms</Link>
						<Link to={homeFragment("contact")}>Contact</Link>
					</div>
					<div>
						<h2>Community</h2>
						<a href={discordUrl}>Discord</a>
						<a href={githubUrl}>GitHub</a>
					</div>
				</div>
				<p className="fine-print">&copy; {props.copyrightYear} Ryot</p>
			</div>
		</footer>
	);
}

function SiteHeader() {
	const { data: configData } = useConfigData();
	const [isMenuOpen, setIsMenuOpen] = useState(false);
	const closeMenu = () => setIsMenuOpen(false);

	return (
		<header className="masthead">
			<div className="wrap">
				<nav className="nav" aria-label="Main">
					<Link to={$path("/")} className="brand">
						<span className="mark" aria-hidden="true" />
						Ryot
					</Link>
					<div className="links">
						{productSections.map((section) => (
							<Link key={section.id} to={homeFragment(section.id)}>
								{section.label}
							</Link>
						))}
						<a href={docsUrl}>Docs</a>
					</div>
					<div className="nav-end">
						{configData?.isLoggedIn ? (
							<Link to={$path("/me")} className="btn btn-card">
								Your account
							</Link>
						) : (
							<>
								<Link to={startUrl}>Sign in</Link>
								<Link to={startUrl} className="btn btn-card">
									Start free trial
								</Link>
							</>
						)}
						<button
							type="button"
							className="menu-btn"
							aria-controls="site-menu"
							aria-expanded={isMenuOpen}
							onClick={() => setIsMenuOpen(!isMenuOpen)}
						>
							Menu
						</button>
					</div>
				</nav>
				<div id="site-menu" className="menu" hidden={!isMenuOpen}>
					{productSections.map((section) => (
						<Link key={section.id} onClick={closeMenu} to={homeFragment(section.id)}>
							{section.label}
						</Link>
					))}
					<a href={docsUrl}>Docs</a>
					{configData?.isLoggedIn ? (
						<Link to={$path("/me")} onClick={closeMenu}>
							Your account
						</Link>
					) : (
						<Link to={startUrl} onClick={closeMenu}>
							Sign in or start a trial
						</Link>
					)}
				</div>
			</div>
		</header>
	);
}
