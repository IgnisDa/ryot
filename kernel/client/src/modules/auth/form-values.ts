import { PASSWORD_MIN_LENGTH } from "@ryot-io/contract/modules/account/schemas";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export type CredentialsValues = { email: string; password: string };

export const normalizeCredentials = (values: CredentialsValues): CredentialsValues => ({
	password: values.password,
	email: values.email.trim().toLowerCase(),
});

export const validateEmail = (t: (message: Message) => Text, value: string) =>
	/^\S+@\S+\.\S+$/.test(value.trim())
		? undefined
		: t(kernelMessage("client.auth.validation.email"));

export const passwordHint = kernelMessage("client.auth.password-hint", {
	minimum: PASSWORD_MIN_LENGTH,
});

/** For a password being chosen; signing in only needs one to be typed. */
export const validateNewPassword = (t: (message: Message) => Text, value: string) =>
	value.length >= PASSWORD_MIN_LENGTH
		? undefined
		: t(kernelMessage("client.auth.validation.password", { minimum: PASSWORD_MIN_LENGTH }));

export const registrationName = (email: string) => email.split("@", 1)[0] || email;
