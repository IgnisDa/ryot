import { IntegrationId } from "@ryot-io/contract/schema/brands";
import { Schema } from "effect";

import { ExtensionStatus } from "./engine/controls";
import { PlaybackSample } from "./engine/observers";
import { Connection } from "./engine/state";

/** Sent by the page observer, which waits for no answer. */
export const PageMessage = Schema.Struct({
	sample: PlaybackSample,
	type: Schema.Literal("playback"),
});

/** Asked of the page observer in a tab's top frame, which answers with its `PageFacts`. */
export const READ_PAGE = "read-page";

const Tab = Schema.NullOr(Schema.Struct({ id: Schema.Finite, url: Schema.String }));

/** Sent by the popup and the setup page. */
export const ControlMessage = Schema.Union([
	Schema.Struct({ type: Schema.Literal("refresh") }),
	Schema.Struct({ type: Schema.Literal("disconnect") }),
	Schema.Struct({ tab: Tab, type: Schema.Literal("status") }),
	Schema.Struct({ paused: Schema.Boolean, type: Schema.Literal("set-paused") }),
	Schema.Struct({ connection: Connection, type: Schema.Literal("connect") }),
	Schema.Struct({
		allowed: Schema.Boolean,
		integrationId: IntegrationId,
		type: Schema.Literal("set-allowed"),
	}),
	Schema.Struct({
		site: Schema.String,
		excluded: Schema.Boolean,
		integrationId: IntegrationId,
		type: Schema.Literal("set-excluded"),
	}),
]);
export type ControlMessage = typeof ControlMessage.Type;

/** `status` answers a `status` message; `failed` says the change did not happen. */
export const ControlAnswer = Schema.Struct({
	failed: Schema.Boolean,
	status: Schema.NullOr(ExtensionStatus),
});
export type ControlAnswer = typeof ControlAnswer.Type;
