import { BunHttpServer } from "@effect/platform-bun";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { schemaValidationFailed, ValidationFailed } from "@ryot-io/contract/errors";
import { Cause, Effect, FileSystem, Layer, Result, Schema } from "effect";
import {
	HttpEffect,
	HttpMiddleware,
	HttpRouter,
	HttpServer,
	HttpServerRequest,
	HttpServerRespondable,
	HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder, HttpApiError, HttpApiScalar } from "effect/http-api";

import { unexpected } from "#lib/domain/logged-rejection";
import {
	AdminMiddlewareLive,
	AuthMiddlewareLive,
	AuthService,
	BrowserAccessLive,
} from "#modules/accounts/auth/service";
import {
	AccountDeletionRoutesLive,
	UserSettingsRoutesLive,
} from "#modules/accounts/preferences/routes";
import { ReleaseNotesRoutesLive } from "#modules/accounts/release-notes/routes";
import { ApplicationsRoutesLive } from "#modules/applications/routes";
import { UploadsRoutesLive, UploadTransfersRoutesLive } from "#modules/assets/routes";
import { AssistantRoutesLive } from "#modules/assistant/routes";
import { AutomationsRoutesLive } from "#modules/automations/routes";
import { BackupDownloadsRoutesLive, BackupsRoutesLive } from "#modules/backups/routes";
import { BrowserSourcesRoutesLive } from "#modules/browser-sources/routes";
import { CalendarSourcesRoutesLive } from "#modules/calendar-sources/routes";
import { CollectionsRoutesLive } from "#modules/collections/routes";
import {
	ContentReportsAdminRoutesLive,
	ContentReportsRoutesLive,
} from "#modules/content-reports/routes";
import { EntityProvidersRoutesLive } from "#modules/entities/providers/routes";
import { EntitiesRoutesLive } from "#modules/entities/routes";
import { EntityUserDataRoutesLive } from "#modules/entities/user-data/routes";
import { EventsRoutesLive } from "#modules/events/routes";
import { ImportDownloadsRoutesLive, ImportsRoutesLive } from "#modules/imports/routes";
import { UpgradeReportRoutesLive } from "#modules/imports/upgrade-report";
import {
	InstanceAdminRoutesLive,
	ServerLogDownloadsRoutesLive,
	ServerLogsRoutesLive,
} from "#modules/instance-admin/routes";
import { IntegrationsRoutesLive } from "#modules/integrations/routes";
import { LiveUpdatesRoutesLive } from "#modules/live-updates/routes";
import { McpService, protectedResourceMetadata } from "#modules/mcp/service";
import { NotificationsRoutesLive } from "#modules/notifications/routes";
import { OAuthConnectionsRoutesLive } from "#modules/oauth-connections/routes";
import { PageBundlesRoutesLive } from "#modules/pages/bundles/routes";
import { PagesRoutesLive } from "#modules/pages/preparation/routes";
import { PluginDownloadsRoutesLive, PluginsRoutesLive } from "#modules/plugins/routes";
import { PublishingRoutesLive } from "#modules/publishing/routes";
import { PublishingService } from "#modules/publishing/service";
import { RelationshipsRoutesLive } from "#modules/relationships/routes";
import { RemindersRoutesLive } from "#modules/reminders/routes";
import { AdminRyotQLRoutesLive, RyotQLRoutesLive } from "#modules/ryotql/routes";
import { SystemRoutesLive } from "#modules/system/routes";
import { TestSupportRoutesLive } from "#modules/test-support/routes";
import { AppConfig } from "#platform/config/service";
import { RequestLogUrl } from "#platform/http/request-log-url";
import { logHttpResponse } from "#platform/http/response-logger";

const mimeTypes: Record<string, string> = {
	ttf: "font/ttf",
	otf: "font/otf",
	png: "image/png",
	gif: "image/gif",
	jpg: "image/jpeg",
	woff: "font/woff",
	jpeg: "image/jpeg",
	webp: "image/webp",
	avif: "image/avif",
	ico: "image/x-icon",
	woff2: "font/woff2",
	svg: "image/svg+xml",
	wasm: "application/wasm",
	css: "text/css; charset=utf-8",
	txt: "text/plain; charset=utf-8",
	map: "application/json; charset=utf-8",
	json: "application/json; charset=utf-8",
	webmanifest: "application/manifest+json",
	js: "application/javascript; charset=utf-8",
	mjs: "application/javascript; charset=utf-8",
};

const mimeType = (path: string) => {
	const extension = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
	return mimeTypes[extension] ?? "text/html; charset=utf-8";
};

const mapRouterError = <A, E, R>(self: Effect.Effect<A, E, R>) =>
	self.pipe(
		Effect.catchIf(
			(error) => !HttpServerRespondable.isRespondable(error),
			(error) =>
				Effect.logError("Unhandled router failure", error).pipe(
					Effect.andThen(Effect.fail(unexpected())),
				),
		),
	);

const decodeErrorsAsBadRequest = <A, E, R>(self: Effect.Effect<A, E, R>) =>
	Effect.catchCause(self, (cause) => {
		const defect = Cause.findDefect(cause);
		if (Result.isSuccess(defect) && HttpApiError.HttpApiSchemaError.is(defect.success)) {
			const { kind, cause: schemaError } = defect.success;
			return Effect.logDebug("Request decoding failed", kind).pipe(
				Effect.andThen(
					Schema.encodeUnknownEffect(ValidationFailed)(schemaValidationFailed(schemaError.issue)),
				),
				Effect.flatMap((body) => HttpServerResponse.json(body, { status: 400 })),
				Effect.orDie,
			);
		}
		return Effect.failCause(cause);
	});

const ApiLive = HttpApiBuilder.layer(RyotHttpApi).pipe(
	Layer.provide(
		Layer.mergeAll(
			ApplicationsRoutesLive,
			UpgradeReportRoutesLive,
			SystemRoutesLive,
			AutomationsRoutesLive,
			AssistantRoutesLive,
		),
	),
	Layer.provide(BackupsRoutesLive),
	Layer.provide(BackupDownloadsRoutesLive),
	Layer.provide(
		Layer.mergeAll(
			RelationshipsRoutesLive,
			RemindersRoutesLive,
			ContentReportsRoutesLive,
			ContentReportsAdminRoutesLive,
		),
	),
	Layer.provide(EntitiesRoutesLive),
	Layer.provide(EntityProvidersRoutesLive),
	Layer.provide(
		Layer.mergeAll(
			EntityUserDataRoutesLive,
			AccountDeletionRoutesLive,
			UserSettingsRoutesLive,
			ReleaseNotesRoutesLive,
		),
	),
	Layer.provide(EventsRoutesLive),
	Layer.provide(UploadsRoutesLive),
	Layer.provide(UploadTransfersRoutesLive),
	Layer.provide(CalendarSourcesRoutesLive),
	Layer.provide(Layer.merge(PluginsRoutesLive, PluginDownloadsRoutesLive)),
	Layer.provide(
		Layer.mergeAll(
			PublishingRoutesLive,
			CollectionsRoutesLive,
			PagesRoutesLive,
			PageBundlesRoutesLive,
		),
	),
	Layer.provide(
		Layer.mergeAll(
			InstanceAdminRoutesLive,
			ServerLogsRoutesLive,
			ServerLogDownloadsRoutesLive,
			AdminRyotQLRoutesLive,
			TestSupportRoutesLive,
		),
	),
	Layer.provide(ImportsRoutesLive),
	Layer.provide(ImportDownloadsRoutesLive),
	Layer.provide(
		Layer.mergeAll(
			IntegrationsRoutesLive,
			BrowserSourcesRoutesLive,
			NotificationsRoutesLive,
			OAuthConnectionsRoutesLive,
		),
	),
	Layer.provide(Layer.mergeAll(RyotQLRoutesLive, LiveUpdatesRoutesLive)),
	Layer.provide(Layer.mergeAll(AuthMiddlewareLive, AdminMiddlewareLive, BrowserAccessLive)),
);

const ScalarLive = HttpApiScalar.layer(RyotHttpApi, { path: "/docs" });

const DecodeErrorsAsBadRequestLive = HttpRouter.middleware(decodeErrorsAsBadRequest, {
	global: true,
});

const ApiWithScalarLive = Layer.mergeAll(ApiLive, ScalarLive, DecodeErrorsAsBadRequestLive);

export const registerRootRoutes = Effect.fn("registerRootRoutes")(function* <E, R, SE, SR>(
	router: HttpRouter.HttpRouter,
	api: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
	authHandler: (request: Request) => Promise<Response>,
	serveStatic: (pathname: string) => Effect.Effect<HttpServerResponse.HttpServerResponse, SE, SR>,
	frontendUrl: string,
) {
	const cors = HttpMiddleware.cors({
		credentials: false,
		allowedOrigins: ["*"],
		exposedHeaders: ["Mcp-Session-Id", "WWW-Authenticate"],
	});
	yield* router.addGlobalMiddleware(cors);
	for (const document of ["oauth-authorization-server", "openid-configuration"]) {
		yield* router.add("GET", `/.well-known/${document}/api/auth`, (request) =>
			HttpEffect.fromWebHandler((native) => {
				const url = new URL(native.url);
				url.pathname = `/api/auth/.well-known/${document}`;
				return authHandler(
					new Request(url.toString(), { method: native.method, headers: native.headers }),
				);
			}).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request)),
		);
	}
	yield* router.add("*", "/api/auth/*", (request) =>
		HttpEffect.fromWebHandler(authHandler).pipe(
			Effect.provideService(HttpServerRequest.HttpServerRequest, request),
		),
	);
	yield* router.add("*", "/_i/*", (request) => {
		const [pathname, search = ""] = request.url.split("?", 2);
		const rewritten = `/webhooks/integrations/${pathname?.slice(4) ?? ""}${search ? `?${search}` : ""}`;
		return api.pipe(
			Effect.provideService(
				HttpServerRequest.HttpServerRequest,
				request.modify({ url: rewritten }),
			),
		);
	});
	yield* router.prefixed("/api").add("*", "*", api);
	yield* router.add("*", "*", (request) => {
		const url = new URL(request.originalUrl, frontendUrl);
		if (url.pathname.startsWith("/api/")) {
			return Effect.succeed(HttpServerResponse.empty({ status: 404 }));
		}
		return serveStatic(url.pathname);
	});
});

const requestLogger = HttpMiddleware.make((httpApp) =>
	Effect.gen(function* () {
		const logUrl = yield* RequestLogUrl;
		const request = yield* HttpServerRequest.HttpServerRequest;
		const url = (yield* logUrl.resolve(request)).replace(/[?#].*$/, "");
		if (url.startsWith("/@") || url.startsWith("/embed/")) {
			return yield* httpApp;
		}
		if (
			url.startsWith("/api/visitors/") ||
			url.startsWith("/api/publishing") ||
			url.startsWith("/s/")
		) {
			return HttpServerResponse.setHeaders(yield* httpApp, {
				"referrer-policy": "no-referrer",
				"x-robots-tag": "noindex, nofollow",
				"cache-control": "private, no-store",
				"content-security-policy": "frame-ancestors 'none'",
			});
		}
		return yield* logHttpResponse(httpApp, request, url);
	}),
);

// eslint-disable-next-line react-hooks/rules-of-hooks -- Effect router registration, not React.
const RootRoutesLive = HttpRouter.use((router) =>
	Effect.gen(function* () {
		const auth = yield* AuthService;
		const mcp = yield* McpService;
		const config = yield* AppConfig;
		const fs = yield* FileSystem.FileSystem;
		const api = yield* HttpRouter.toHttpEffect(ApiWithScalarLive).pipe(mapRouterError);

		const publishing = yield* PublishingService;
		const serveStatic = Effect.fn("serveStatic")(function* (pathname: string) {
			if (pathname.startsWith("/@") || pathname.startsWith("/embed/")) {
				const embed = pathname.startsWith("/embed/");
				const path = embed ? pathname.slice(6) : pathname;
				const published = yield* publishing.metadata(path, embed).pipe(Effect.option);
				const allowed = published._tag === "Some";
				const headers = {
					"referrer-policy": "no-referrer",
					"cache-control": "private, no-store",
					"content-security-policy":
						allowed && embed ? "frame-ancestors *" : "frame-ancestors 'none'",
					"x-robots-tag":
						allowed && !embed && published.value.indexed ? "index, follow" : "noindex, nofollow",
				};
				if (!allowed) {
					return HttpServerResponse.empty({ headers, status: 404 });
				}
				const html = yield* fs.readFileString(`${config.server.clientDir}/index.html`);
				const title = Bun.escapeHTML(published.value.title);
				return HttpServerResponse.text(
					html.replace(
						/<title>.*?<\/title>/,
						() => `<title>${title}</title><meta property="og:title" content="${title}">`,
					),
					{ headers, contentType: "text/html; charset=utf-8" },
				);
			}
			const path =
				pathname === "/"
					? `${config.server.clientDir}/index.html`
					: `${config.server.clientDir}${pathname}`;
			const exists = yield* fs.exists(path);
			const target = exists ? path : `${config.server.clientDir}/index.html`;
			const bytes = yield* fs.readFile(target);
			return HttpServerResponse.uint8Array(bytes, { contentType: mimeType(target) });
		});

		yield* router.add("*", "/api/mcp", mcp.handle.pipe(mapRouterError));
		yield* router.add(
			"GET",
			"/.well-known/oauth-protected-resource/api/mcp",
			HttpServerResponse.json(protectedResourceMetadata(config.frontendUrl)).pipe(Effect.orDie),
		);
		yield* registerRootRoutes(
			router,
			api.pipe(mapRouterError),
			auth.handler,
			serveStatic,
			config.frontendUrl,
		);
	}),
);

const BunServerLive = Layer.unwrap(
	Effect.map(AppConfig, (config) =>
		BunHttpServer.layer({ idleTimeout: 60, port: config.port, hostname: "0.0.0.0" }),
	),
);

const ListeningLive = Layer.effectDiscard(
	Effect.gen(function* () {
		const server = yield* HttpServer.HttpServer;
		yield* Effect.logInfo("app backend listening").pipe(
			Effect.annotateLogs({ url: HttpServer.formatAddress(server.address) }),
		);
	}),
);

export const ServerLive = Layer.mergeAll(
	HttpRouter.serve(RootRoutesLive, {
		disableLogger: true,
		disableListenLog: true,
		middleware: requestLogger,
	}),
	ListeningLive,
).pipe(
	Layer.provide(RequestLogUrl.layer),
	Layer.provide(
		Layer.succeed(HttpMiddleware.TracerDisabledWhen, (request) =>
			request.url.startsWith("/api/oauth-connections/providers/"),
		),
	),
	Layer.provide(BunServerLive),
);
