import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { Effect, ManagedRuntime } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { type ReactNode, useEffect, useState } from "react";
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
	{ id: "trackers", label: "Trackers" },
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
				"Ryot keeps your movies, shows, books, games, music and workouts in one library, with trackers for anything else. Run it on your own server, or let us host it.",
		},
	];
};

export const links: LinksFunction = () => {
	return [
		{ href: stylesheet, rel: "stylesheet" },
		{ rel: "icon", sizes: "16x16", type: "image/png", href: "/favicon-16x16.png" },
		{ rel: "icon", sizes: "32x32", type: "image/png", href: "/favicon-32x32.png" },
	];
};

export const loader = () => ({ copyrightYear: new Date().getFullYear() });

export function Layout(props: { children: ReactNode }) {
	const rootData = useRouteLoaderData<typeof loader>("root");

	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<Meta />
				<Links />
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

const marketingRuntime = ManagedRuntime.make(FetchHttpClient.layer);
export default function App() {
	const { pathname } = useLocation();
	useEffect(() => {
		const { hostname } = window.location;
		if (
			!["ryot.io", "www.ryot.io"].includes(hostname) ||
			!["/", "/features", "/pricing-promise"].includes(pathname)
		) {
			return;
		}
		marketingRuntime.runFork(
			Effect.flatMap(HttpClient.HttpClient, (http) =>
				http.execute(
					HttpClientRequest.post("https://umami.diptesh.me/api/send").pipe(
						HttpClientRequest.bodyJsonUnsafe({
							type: "event",
							payload: { hostname, url: pathname, website: "65cf9bb3-381b-4ea4-b87d-b40a23a0204f" },
						}),
					),
				),
			).pipe(
				Effect.provideService(FetchHttpClient.RequestInit, {
					redirect: "error",
					credentials: "omit",
					referrerPolicy: "no-referrer",
				}),

				Effect.ignore,
			),
		);
	}, [pathname]);
	return <Outlet />;
}

export function ErrorBoundary(props: Route.ErrorBoundaryProps) {
	if (isRouteErrorResponse(props.error) && props.error.status === 404) {
		return (
			<section className="page">
				<div className="wrap page-head">
					<h1 className="page-title">Page not found</h1>
					<p className="lede">
						There's nothing at this address. The link may be mistyped, or the page may have moved.
					</p>
					<div className="ctas">
						<Link to={$path("/")} className="btn btn-primary">
							Go to the homepage
						</Link>
						<a href={docsUrl}>Read the docs</a>
					</div>
				</div>
			</section>
		);
	}

	return (
		<section className="page">
			<div className="wrap page-head">
				<h1 className="page-title">Something went wrong</h1>
				<p className="lede">
					The problem is on our side. Reload the page, or open a support ticket if it keeps
					happening.
				</p>
				<div className="ctas">
					<Link to={$path("/")} className="btn btn-primary">
						Go to the homepage
					</Link>
					<Link to={$path("/support")}>Open a support ticket</Link>
				</div>
			</div>
		</section>
	);
}

function SiteFooter(props: { copyrightYear?: number }) {
	return (
		<footer data-surface="pine" className="site-footer">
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
						<h2>Get started</h2>
						<a href={docsUrl}>Documentation</a>
						<a href={installGuideUrl}>Install guide</a>
						<a href={demoUrl}>Demo</a>
					</div>
					<div>
						<h2>Ryot</h2>
						<Link to={$path("/pricing-promise")}>Pricing promise</Link>
						<Link to={$path("/terms")}>Terms</Link>
						<Link to={$path("/privacy")}>Privacy policy</Link>
						<Link to={$path("/support")}>Support</Link>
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
		<header data-surface="pine" className="masthead">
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
							<Link to={$path("/me")}>Your account</Link>
						) : (
							<Link to={startUrl}>Sign in</Link>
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
							Sign in
						</Link>
					)}
				</div>
			</div>
		</header>
	);
}
