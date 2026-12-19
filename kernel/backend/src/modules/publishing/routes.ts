import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestClientAddress } from "#modules/accounts/auth/client-address";

import { unavailable } from "./errors";
import type { Viewer } from "./resolve";
import { PublishingService } from "./service";

type Service = PublishingService["Service"];

/** Sharing belongs to the owner's own app, never to a connected one. */
const owner = <A, E, R>(use: (service: Service, viewer: Viewer) => Effect.Effect<A, E, R>) =>
	Effect.gen(function* () {
		const auth = yield* AuthorizationContext;
		if (!isFirstPartyCredential(auth.credential) || auth.accessClass !== "standard") {
			return yield* unavailable();
		}
		return yield* use(yield* PublishingService, { auth, user: yield* CurrentUser });
	}).pipe(dieOnDbError);

const visitor = <A, E, R>(use: (service: Service) => Effect.Effect<A, E, R>) =>
	Effect.flatMap(PublishingService, use).pipe(dieOnDbError);

export const PublishingRoutesLive = Layer.merge(
	HttpApiBuilder.group(RyotHttpApi, "publishing", (h) =>
		h
			.handle("pages", () => owner((service, { user }) => service.pages(user.id)))
			.handle("sources", () => owner((service, viewer) => service.sources(viewer)))
			.handle("page", ({ params }) =>
				owner((service, { user }) => service.page(user.id, params.page)),
			)
			.handle("start", ({ payload }) => owner((service, viewer) => service.start(viewer, payload)))
			.handle("preview", ({ payload }) =>
				owner((service, viewer) => service.preview(viewer, payload.draft)),
			)
			.handle("save", ({ payload }) => owner((service, { user }) => service.save(user.id, payload)))
			.handle("publish", ({ payload }) =>
				owner((service, viewer) => service.publish(viewer, payload)),
			)
			.handle("audience", ({ payload }) =>
				owner((service, { user }) => service.audience(user.id, payload)),
			)
			.handle("link", ({ payload }) => owner((service, { user }) => service.link(user.id, payload)))
			.handle("addLink", ({ payload }) =>
				owner((service, { user }) => service.addLink(user.id, payload)),
			)
			.handle("resetLink", ({ payload }) =>
				owner((service, { user }) => service.resetLink(user.id, payload)),
			)
			.handle("removeLink", ({ payload }) =>
				owner((service, { user }) => service.removeLink(user.id, payload)),
			)
			.handle("duplicate", ({ payload }) =>
				owner((service, { user }) => service.duplicate(user.id, payload.page)),
			)
			.handle("remove", ({ payload }) =>
				owner((service, { user }) => service.remove(user.id, payload.page)),
			),
	),
	HttpApiBuilder.group(RyotHttpApi, "visitors", (h) =>
		h
			.handle("publicPage", ({ payload }) => visitor((service) => service.visit(payload)))
			.handle("exchange", ({ payload, request }) =>
				visitor((service) =>
					service.exchange(
						payload,
						requestClientAddress(new Headers(request.headers)) ?? "unknown",
					),
				),
			)
			.handle("read", ({ payload }) => visitor((service) => service.read(payload)))
			.handle("rows", ({ payload }) => visitor((service) => service.rows(payload))),
	),
);
