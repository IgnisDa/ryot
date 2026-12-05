import type { MetaFunction } from "react-router";
import { Link } from "react-router";
import { $path } from "safe-routes";

import { getBlogPost } from "~/content/blog-registry";

import type { Route } from "./+types/blog.$slug";

export function loader({ params }: Route.LoaderArgs) {
	if (!getBlogPost(params.slug)) {
		// React Router uses thrown responses to render the route-level 404 boundary.
		// oxlint-disable-next-line typescript/only-throw-error
		throw new Response("Not Found", { status: 404 });
	}

	return null;
}

export const meta: MetaFunction<typeof loader> = ({ params }) => {
	const post = getBlogPost(params.slug);

	if (!post) {
		return [{ title: "Page not found | Ryot" }];
	}

	return [
		{ title: `${post.frontmatter.title} | Ryot` },
		{ name: "description", content: post.frontmatter.description },
	];
};

export default function Page(props: Route.ComponentProps) {
	const post = getBlogPost(props.params.slug);

	if (!post) {
		return null;
	}

	const Article = post.content;
	const tableOfContents = post.tableOfContents ?? [];
	const publishedDate = new Intl.DateTimeFormat("en-GB", {
		timeZone: "UTC",
		dateStyle: "long",
	}).format(new Date(`${post.frontmatter.publishedAt}T00:00:00Z`));
	const labels = new Intl.ListFormat("en-GB", { type: "conjunction" }).format(
		post.frontmatter.properties.labels,
	);

	return (
		<section className="page">
			<div className="wrap">
				<div className="page-head">
					<p>
						<Link to={$path("/")} className="back">
							Back to Ryot
						</Link>
					</p>
					<h1 className="page-title">{post.frontmatter.title}</h1>
					<p className="lede">{post.frontmatter.description}</p>
					<p className="byline">
						Published on <time dateTime={post.frontmatter.publishedAt}>{publishedDate}</time>. Filed
						under {labels}.
					</p>
				</div>
				<div className={tableOfContents.length ? "doc" : undefined}>
					{tableOfContents.length ? (
						<nav className="toc" aria-label="Contents">
							<b>Contents</b>
							{tableOfContents.map((item) => (
								<a
									key={item.id}
									href={`#${item.id}`}
									className={item.depth === 3 ? "sub" : undefined}
								>
									{item.label}
								</a>
							))}
						</nav>
					) : null}
					<article className="prose">
						<Article />
					</article>
				</div>
			</div>
		</section>
	);
}
