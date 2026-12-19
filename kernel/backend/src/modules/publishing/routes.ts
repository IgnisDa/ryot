import { AuthorizationContext, CurrentUser } from "@ryot-io/contract/auth-middleware";
import { RyotHttpApi } from "@ryot-io/contract/contract";
import { dieOnDbError } from "@ryot-io/contract/errors";
import { isFirstPartyCredential } from "@ryot-io/contract/oauth";
import { Effect, Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { requestClientAddress } from "#modules/accounts/auth/client-address";

import { unavailable } from "./capture";
import { PublishingService } from "./service";

const owner = Effect.gen(function* () {
	const auth = yield* AuthorizationContext;
	if (!isFirstPartyCredential(auth.credential) || auth.accessClass !== "standard") {
		return yield* unavailable();
	}
	return { auth, user: yield* CurrentUser, service: yield* PublishingService };
});
export const PublishingRoutesLive = Layer.merge(
	HttpApiBuilder.group(RyotHttpApi, "publishing", (h) =>
		h
			.handle("entryOptions", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.entryOptions(user, payload.id)),
					dieOnDbError,
				),
			)
			.handle("records", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, auth, service }) => service.records(user, auth, payload)),
					dieOnDbError,
				),
			)
			.handle("dataset", () =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.dataset(user)),
					dieOnDbError,
				),
			)
			.handle("updateNow", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.updatePage(payload.page, user.id)),
					dieOnDbError,
				),
			)
			.handle("review", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ auth, user, service }) =>
						service.review(user, auth, payload.page, payload.section),
					),
					dieOnDbError,
				),
			)
			.handle("addLink", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.addLink(user, payload)),
					dieOnDbError,
				),
			)
			.handle("address", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) =>
						service.address(user, payload.page, payload.address),
					),
					dieOnDbError,
				),
			)
			.handle("prepare", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, auth, service }) => service.prepare(user, auth, payload)),
					dieOnDbError,
				),
			)
			.handle("publish", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.publish(user, payload.preparation)),
					dieOnDbError,
				),
			)
			.handle("copy", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.copy(user, payload.page, payload.link)),
					dieOnDbError,
				),
			)
			.handle("pages", () =>
				owner.pipe(
					Effect.flatMap(({ user, service }) => service.pages(user)),
					dieOnDbError,
				),
			)
			.handle("withdraw", ({ payload }) =>
				owner.pipe(
					Effect.flatMap(({ user, service }) =>
						service.withdraw(user, payload.page, payload.action, payload.link, payload.item),
					),
					dieOnDbError,
				),
			),
	),
	HttpApiBuilder.group(RyotHttpApi, "visitors", (h) =>
		h
			.handle("publicPage", ({ payload }) =>
				Effect.flatMap(PublishingService, (s) => s.publicPage(payload)).pipe(dieOnDbError),
			)
			.handle("exchange", ({ payload, request }) =>
				Effect.flatMap(PublishingService, (s) =>
					s.exchange(payload, requestClientAddress(new Headers(request.headers)) ?? "unknown"),
				).pipe(dieOnDbError),
			)
			.handle("read", ({ payload }) =>
				Effect.flatMap(PublishingService, (s) => s.read(payload)).pipe(dieOnDbError),
			),
	),
);
