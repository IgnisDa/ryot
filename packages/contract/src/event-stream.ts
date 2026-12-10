import { Duration } from "effect";

/** Every server-sent event stream writes a comment frame this often, so clients can detect dead connections. */
export const EVENT_STREAM_HEARTBEAT_INTERVAL = Duration.seconds(25);
