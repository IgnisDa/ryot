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
} from "#modules/accounts/auth/service";
import { UserSettingsRoutesLive } from "#modules/accounts/preferences/routes";
import { ReleaseNotesRoutesLive } from "#modules/accounts/release-notes/routes";
import { ApplicationsRoutesLive } from "#modules/applications/routes";
import { UploadsRoutesLive, UploadTransfersRoutesLive } from "#modules/assets/routes";
import { AssistantRoutesLive } from "#modules/assistant/routes";
import { AutomationsRoutesLive } from "#modules/automations/routes";
import { BackupDownloadsRoutesLive, BackupsRoutesLive } from "#modules/backups/routes";
import { CalendarSourcesRoutesLive } from "#modules/calendar-sources/routes";
import { CollectionsRoutesLive } from "#modules/collections/routes";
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
import {
	PublicationMiddlewareLive,
	PublicationsRoutesLive,
	PublicationVisitsRoutesLive,
} from "#modules/publications/routes";
import { RelationshipsRoutesLive } from "#modules/relationships/routes";
import { RemindersRoutesLive } from "#modules/reminders/routes";
import { AdminRyotQLRoutesLive, RyotQLRoutesLive } from "#modules/ryotql/routes";
import { SavedViewsRoutesLive } from "#modules/saved-views/routes";
import { SystemRoutesLive } from "#modules/system/routes";
import { TestSupportRoutesLive } from "#modules/test-support/routes";
import { AppConfig } from "#platform/config/service";
import { RequestLogUrl } from "#platform/http/request-log-url";
import { logHttpResponseAtRoot } from "#platform/http/response-logger";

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
			return Effect.logDebug("Request decoding failed", kind, schemaError.message).pipe(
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
	Layer.provide(Layer.merge(RelationshipsRoutesLive, RemindersRoutesLive)),
	Layer.provide(EntitiesRoutesLive),
	Layer.provide(EntityProvidersRoutesLive),
	Layer.provide(
		Layer.mergeAll(EntityUserDataRoutesLive, UserSettingsRoutesLive, ReleaseNotesRoutesLive),
	),
	Layer.provide(EventsRoutesLive),
	Layer.provide(UploadsRoutesLive),
	Layer.provide(UploadTransfersRoutesLive),
	Layer.provide(SavedViewsRoutesLive),
	Layer.provide(CalendarSourcesRoutesLive),
	Layer.provide(Layer.merge(PluginsRoutesLive, PluginDownloadsRoutesLive)),
	Layer.provide(Layer.mergeAll(CollectionsRoutesLive, PagesRoutesLive, PageBundlesRoutesLive)),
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
		Layer.mergeAll(IntegrationsRoutesLive, NotificationsRoutesLive, OAuthConnectionsRoutesLive),
	),
	Layer.provide(
		Layer.mergeAll(
			RyotQLRoutesLive,
			LiveUpdatesRoutesLive,
			PublicationsRoutesLive,
			PublicationVisitsRoutesLive,
		),
	),
	Layer.provide(Layer.mergeAll(AuthMiddlewareLive, AdminMiddlewareLive, PublicationMiddlewareLive)),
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
		return yield* logHttpResponseAtRoot(
			Effect.provideService(httpApp, HttpServerRequest.HttpServerRequest, request),
			url,
			{},
			"Debug",
		);
	}),
);

// oxlint-disable-next-line react-hooks/rules-of-hooks -- Effect router registration, not React.
const RootRoutesLive = HttpRouter.use((router) =>
	Effect.gen(function* () {
		const auth = yield* AuthService;
		const mcp = yield* McpService;
		const config = yield* AppConfig;
		const fs = yield* FileSystem.FileSystem;
		const api = yield* HttpRouter.toHttpEffect(ApiWithScalarLive).pipe(mapRouterError);

		const serveStatic = Effect.fn("serveStatic")(function* (pathname: string) {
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
