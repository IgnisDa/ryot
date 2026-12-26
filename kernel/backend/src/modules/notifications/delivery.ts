import type { NotificationChannelSpecifics } from "@ryot-io/contract/modules/notifications/schemas";
import type { TextDirection } from "@ryot-io/i18n/locale";
import type { Text } from "@ryot-io/i18n/text";
import {
	Context,
	Duration,
	Effect,
	Layer,
	Match,
	Option,
	Predicate,
	Redacted,
	Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AppConfig } from "#platform/config/service";
import { EgressDenied, RequirePublicHttps } from "#platform/egress/http-client";

const PROJECT_NAME = "Ryot";
const HTTP_TIMEOUT_MS = 10_000;
const PUSHOVER_DEFAULT_APP_TOKEN = "abd1semr21hv1i5j5kfkm23wf1kd4u";
const AVATAR_URL = "https://ryot.io/icon.png";

const NotificationDeliveryOutcome = Schema.Literals(["failed", "unknown", "skipped"]);

/** A notification rendered in the recipient's interface locale. */
export type NotificationText = {
	readonly body: Text;
	readonly title: Text;
	readonly locale: string;
	readonly direction: TextDirection;
};

const EMAIL_SUBJECT_MAX_CHARACTERS = 120;

/** The first line names the notification; a longer one is cut there and repeated in full below. */
const emailContent = (body: string) => {
	const [firstLine = "", ...rest] = body.trim().split(/\r\n|\r|\n/);
	const characters = Array.from(firstLine.replaceAll(/\s+/g, " "));
	const cut = characters.length > EMAIL_SUBJECT_MAX_CHARACTERS;
	const subject = cut
		? `${characters.slice(0, EMAIL_SUBJECT_MAX_CHARACTERS - 1).join("")}…`
		: characters.join("");
	const message = cut ? body.trim() : rest.join("\n").trim();
	return { subject, message, preview: message === "" ? subject : message.replaceAll(/\s+/g, " ") };
};

type NotificationMailerInput = {
	credentials: { user: string; server: string; password: string };
	mail: { to: string; from: string; html: string; text: string; subject: string };
};

export class NotificationDeliveryError extends Schema.TaggedError<
	NotificationDeliveryError,
	{ readonly brand: unique symbol }
>()("NotificationDeliveryError", {
	message: Schema.String,
	outcome: NotificationDeliveryOutcome,
}) {}

const TelegramResponse = Schema.Struct({ ok: Schema.optional(Schema.Boolean) });
const PushoverResponse = Schema.Struct({ status: Schema.optional(Schema.Int) });
const PushSaferResponse = Schema.Struct({ status: Schema.optional(Schema.Int) });

const decodeTelegramResponse = Schema.decodeEffect(Schema.fromJsonString(TelegramResponse));
const decodePushoverResponse = Schema.decodeEffect(Schema.fromJsonString(PushoverResponse));
const decodePushSaferResponse = Schema.decodeEffect(Schema.fromJsonString(PushSaferResponse));

const encodePathSegment = (value: string) => encodeURIComponent(value);

const jsonRequest = (input: {
	url: string;
	body: Record<string, unknown>;
	headers?: Record<string, string>;
}) =>
	HttpClientRequest.make("POST")(input.url).pipe(
		HttpClientRequest.bodyJsonUnsafe(input.body),
		HttpClientRequest.setHeaders(input.headers ?? {}),
	);

const textRequest = (input: { url: string; body: string; headers?: Record<string, string> }) => {
	let request = HttpClientRequest.make("POST")(input.url);
	request = HttpClientRequest.bodyText(input.body)(request);
	return HttpClientRequest.setHeaders(input.headers ?? {})(request);
};

const originLessBaseUrl = (value: string) => value.replace(/\/+$/, "");

export class NotificationMailer extends Context.Service<NotificationMailer>()(
	"@ryot-io/kernel-backend/modules/notifications/delivery/NotificationMailer",
	{
		make: Effect.succeed({
			send: Effect.fn("NotificationMailer.send")(function* (input: NotificationMailerInput) {
				const { createTransport } = yield* Effect.promise(() => import("nodemailer"));
				const transport = createTransport({
					port: 465,
					secure: true,
					host: input.credentials.server,
					socketTimeout: HTTP_TIMEOUT_MS,
					greetingTimeout: HTTP_TIMEOUT_MS,
					connectionTimeout: HTTP_TIMEOUT_MS,
					auth: { user: input.credentials.user, pass: input.credentials.password },
				});
				const result = yield* Effect.tryPromise({
					try: () => transport.sendMail(input.mail),
					catch: (cause) =>
						Predicate.hasProperty(cause, "code") && cause.code === "EENVELOPE"
							? new NotificationDeliveryError({
									outcome: "failed",
									message: "SMTP sender or recipient was refused",
								})
							: new NotificationDeliveryError({
									outcome: "unknown",
									message: "SMTP request outcome is unknown",
								}),
				});
				return { accepted: result.accepted };
			}),
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}

export class NotificationDeliveryService extends Context.Service<NotificationDeliveryService>()(
	"@ryot-io/kernel-backend/modules/notifications/delivery/NotificationDeliveryService",
	{
		make: Effect.gen(function* () {
			const config = yield* AppConfig;
			const mailer = yield* NotificationMailer;
			const httpClient = yield* HttpClient.HttpClient;

			const sendHttp = Effect.fn("NotificationDeliveryService.sendHttp")(function* (input: {
				provider: string;
				request: HttpClientRequest.HttpClientRequest;
				responseKind?: "telegram" | "pushover" | "pushsafer";
			}) {
				const unknownOutcome = () =>
					new NotificationDeliveryError({
						outcome: "unknown",
						message: `${input.provider} response could not be confirmed`,
					});
				const request = httpClient.execute(input.request).pipe(
					Effect.provideService(RequirePublicHttps, true),
					Effect.mapError((error) =>
						error.reason.cause instanceof EgressDenied
							? new NotificationDeliveryError({
									outcome: "failed",
									message: "Notification destination is blocked by the server's outbound policy",
								})
							: unknownOutcome(),
					),
					Effect.flatMap((response) => {
						if (response.status < 200 || response.status >= 300) {
							return Effect.fail(
								new NotificationDeliveryError({
									outcome: "failed",
									message: `${input.provider} rejected request with status ${response.status}`,
								}),
							);
						}

						return response.text.pipe(
							Effect.mapError(() => unknownOutcome()),
							Effect.flatMap((body) => {
								if (input.responseKind === "telegram") {
									return decodeTelegramResponse(body).pipe(
										Effect.mapError(() => unknownOutcome()),
										Effect.flatMap((payload) => {
											if (payload.ok === true) {
												return Effect.void;
											}
											if (payload.ok === false) {
												return Effect.fail(
													new NotificationDeliveryError({
														outcome: "failed",
														message: "Telegram rejected the notification",
													}),
												);
											}
											return Effect.fail(unknownOutcome());
										}),
									);
								}

								if (input.responseKind === "pushover") {
									return decodePushoverResponse(body).pipe(
										Effect.mapError(() => unknownOutcome()),
										Effect.flatMap((payload) => {
											if (payload.status === 1) {
												return Effect.void;
											}
											if (payload.status === 0) {
												return Effect.fail(
													new NotificationDeliveryError({
														outcome: "failed",
														message: "Pushover rejected the notification",
													}),
												);
											}
											return Effect.fail(unknownOutcome());
										}),
									);
								}

								if (input.responseKind === "pushsafer") {
									return decodePushSaferResponse(body).pipe(
										Effect.mapError(() => unknownOutcome()),
										Effect.flatMap((payload) => {
											if (payload.status === 1) {
												return Effect.void;
											}
											if (payload.status === 0) {
												return Effect.fail(
													new NotificationDeliveryError({
														outcome: "failed",
														message: "PushSafer rejected the notification",
													}),
												);
											}
											return Effect.fail(unknownOutcome());
										}),
									);
								}

								return Effect.void;
							}),
						);
					}),
				);
				yield* request.pipe(
					Effect.timeout(Duration.millis(HTTP_TIMEOUT_MS)),
					Effect.mapError((error) =>
						error instanceof NotificationDeliveryError ? error : unknownOutcome(),
					),
				);
			});

			const prepareEmail = Effect.fn("NotificationDeliveryService.prepareEmail")(function* (input: {
				recipient: string;
				text: NotificationText;
			}) {
				const credentials = config.server.smtp;
				if (Option.isNone(credentials)) {
					return yield* new NotificationDeliveryError({
						outcome: "failed",
						message: "SMTP is not configured",
					});
				}

				const { user, server, mailbox, password } = credentials.value;
				const [{ render }, { default: GenericEmail }] = yield* Effect.promise(() =>
					Promise.all([
						import("@react-email/render"),
						import("@ryot-io/email-templates/emails/generic"),
					]),
				);
				const { subject, message, preview } = emailContent(input.text.body);
				const html = yield* Effect.tryPromise({
					catch: () =>
						new NotificationDeliveryError({
							outcome: "failed",
							message: "Email could not be rendered",
						}),
					try: () =>
						render(
							GenericEmail({
								message,
								preview,
								heading: subject,
								lang: input.text.locale,
								dir: input.text.direction,
							}),
						),
				});

				const prepared: NotificationMailerInput = {
					mail: { html, subject, from: mailbox, to: input.recipient, text: input.text.body },
					credentials: { server, user: Redacted.value(user), password: Redacted.value(password) },
				};
				return {
					execute: mailer
						.send(prepared)
						.pipe(
							Effect.flatMap((result) =>
								result.accepted.length === 0
									? Effect.fail(
											new NotificationDeliveryError({
												outcome: "failed",
												message: "SMTP did not accept the message",
											}),
										)
									: Effect.void,
							),
						),
				};
			});

			const prepare = Effect.fn("NotificationDeliveryService.prepare")(function* (input: {
				text: NotificationText;
				channelSpecifics: NotificationChannelSpecifics;
			}) {
				const { text, channelSpecifics } = input;
				const { title, body: message } = text;
				if (config.server.disableNotifications) {
					yield* Effect.logWarning("notification delivery disabled").pipe(
						Effect.annotateLogs({ channel: channelSpecifics.kind }),
					);
					return yield* new NotificationDeliveryError({
						outcome: "skipped",
						message: "Notification delivery is disabled",
					});
				}
				if (channelSpecifics.kind === "email") {
					return yield* prepareEmail({ text, recipient: channelSpecifics.recipient });
				}
				return {
					execute: Match.value(channelSpecifics).pipe(
						Match.when({ kind: "apprise" }, (specifics) =>
							sendHttp({
								provider: "Apprise",
								request: jsonRequest({
									body: { title, body: message },
									url: `${originLessBaseUrl(specifics.baseUrl)}/notify/${encodePathSegment(specifics.key)}`,
								}),
							}),
						),
						Match.when({ kind: "discord" }, (specifics) =>
							sendHttp({
								provider: "Discord",
								request: jsonRequest({
									url: specifics.webhookUrl,
									body: { content: message, avatar_url: AVATAR_URL, username: PROJECT_NAME },
								}),
							}),
						),
						Match.when({ kind: "gotify" }, (specifics) =>
							sendHttp({
								provider: "Gotify",
								request: jsonRequest({
									headers: { "X-Gotify-Key": specifics.token },
									url: `${originLessBaseUrl(specifics.baseUrl)}/message`,
									body: {
										title,
										message,
										priority: specifics.priority ?? 5,
										extras: { "client::notification": { bigImageUrl: AVATAR_URL } },
									},
								}),
							}),
						),
						Match.when({ kind: "ntfy" }, (specifics) => {
							const headers: Record<string, string> = {
								Title: title,
								Attach: AVATAR_URL,
								Priority: String(specifics.priority ?? 3),
							};
							if (specifics.accessToken) {
								headers["Authorization"] = `Bearer ${specifics.accessToken}`;
							}
							return sendHttp({
								provider: "ntfy",
								request: textRequest({
									headers,
									body: message,
									url: `${originLessBaseUrl(specifics.baseUrl ?? "https://ntfy.sh")}/${encodePathSegment(specifics.topic)}`,
								}),
							});
						}),
						Match.when({ kind: "push_bullet" }, (specifics) =>
							sendHttp({
								provider: "PushBullet",
								request: jsonRequest({
									url: "https://api.pushbullet.com/v2/pushes",
									body: { title, type: "note", body: message },
									headers: { "Access-Token": specifics.accessToken },
								}),
							}),
						),
						Match.when({ kind: "push_over" }, (specifics) => {
							const url = new URL("https://api.pushover.net/1/messages.json");
							url.searchParams.set("user", specifics.userKey);
							url.searchParams.set("title", title);
							url.searchParams.set("message", message);
							url.searchParams.set("token", specifics.appToken ?? PUSHOVER_DEFAULT_APP_TOKEN);
							if (specifics.device) {
								url.searchParams.set("device", specifics.device);
							}
							return sendHttp({
								provider: "Pushover",
								responseKind: "pushover",
								request: textRequest({ body: "", url: url.toString() }),
							});
						}),
						Match.when({ kind: "push_safer" }, (specifics) => {
							const url = new URL("https://www.pushsafer.com/api");
							url.searchParams.set("k", specifics.key);
							url.searchParams.set("m", message);
							url.searchParams.set("t", title);
							return sendHttp({
								provider: "PushSafer",
								responseKind: "pushsafer",
								request: textRequest({ body: "", url: url.toString() }),
							});
						}),
						Match.when({ kind: "telegram" }, (specifics) =>
							sendHttp({
								provider: "Telegram",
								responseKind: "telegram",
								request: jsonRequest({
									url: `https://api.telegram.org/bot${encodePathSegment(specifics.botToken)}/sendMessage`,
									body: {
										text: message,
										chat_id: specifics.chatId,
										message_thread_id: specifics.messageThreadId,
									},
								}),
							}),
						),
						Match.exhaustive,
					),
				};
			});
			return { prepare };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
