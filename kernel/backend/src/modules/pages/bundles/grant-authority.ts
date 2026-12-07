import type { DbError } from "@ryot-io/contract/errors";
import type { JsonValue } from "@ryot-io/contract/schema/json";
import { Context, Effect, Layer } from "effect";

export class ClientArtifactGrantAuthority extends Context.Service<
	ClientArtifactGrantAuthority,
	{ readonly validate: (scope: JsonValue) => Effect.Effect<boolean, DbError> }
>()("@ryot-io/kernel-backend/modules/pages/bundles/grant-authority/ClientArtifactGrantAuthority") {
	static readonly denied = Layer.succeed(this, { validate: () => Effect.succeed(false) });
}
