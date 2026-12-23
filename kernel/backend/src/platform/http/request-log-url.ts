import { RyotHttpApi } from "@ryot-io/contract/contract";
import { LogRouteTemplate } from "@ryot-io/contract/http-annotations";
import { Context } from "effect";
import type { HttpServerRequest } from "effect/http";
import { HttpApi } from "effect/http-api";

const apiPrefix = "/api";
const routeTemplates: string[] = [];

HttpApi.reflect(RyotHttpApi, {
	onGroup: () => undefined,
	onEndpoint: ({ endpoint, mergedAnnotations }) => {
		if (Context.get(mergedAnnotations, LogRouteTemplate)) {
			routeTemplates.push(`${apiPrefix}${endpoint.path}`);
		}
	},
});

const matchesRouteTemplate = (pathname: string, template: string) => {
	const pathSegments = pathname.split("/");
	const templateSegments = template.split("/");
	const hasTerminalWildcard = templateSegments.at(-1) === "*";
	const matchedSegments = hasTerminalWildcard ? templateSegments.slice(0, -1) : templateSegments;
	return (
		(hasTerminalWildcard
			? pathSegments.length >= templateSegments.length
			: pathSegments.length === templateSegments.length) &&
		matchedSegments.every(
			(segment, index) => segment.startsWith(":") || segment === pathSegments[index],
		)
	);
};

export const resolveRequestLogUrl = (request: HttpServerRequest.HttpServerRequest) => {
	const pathname = new URL(request.originalUrl).pathname;
	return routeTemplates.find((template) => matchesRouteTemplate(pathname, template)) ?? request.url;
};
