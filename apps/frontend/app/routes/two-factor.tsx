import { getFormProps, getInputProps, useForm } from "@conform-to/react";
import { parseWithZod } from "@conform-to/zod/v4";
import {
	Anchor,
	Button,
	Center,
	Container,
	PinInput,
	Stack,
	Text,
	TextInput,
} from "@mantine/core";
import {
	UserTwoFactorVerifyMethod,
	VerifyTwoFactorDocument,
	VerifyTwoFactorErrorVariant,
} from "@ryot/generated/graphql/backend/graphql";
import { useState } from "react";
import { data, Form, Link, redirect } from "react-router";
import { $path } from "safe-routes";
import { match } from "ts-pattern";
import { z } from "zod";
import {
	combineHeaders,
	createToastHeaders,
	getCookiesForApplication,
	redirectWithToast,
	serverGqlService,
	twoFactorSessionStorage,
} from "~/lib/utilities.server";
import type { Route } from "./+types/two-factor";

const getTwoFactorSession = async (request: Request) => {
	const session = await twoFactorSessionStorage.getSession(
		request.headers.get("cookie"),
	);
	const challengeToken = session.get("challengeToken") as string | undefined;
	return { session, challengeToken };
};

const redirectToLogin = async (
	session: Awaited<ReturnType<typeof getTwoFactorSession>>["session"],
	message: string,
) =>
	redirectWithToast(
		$path("/auth"),
		{ message, type: "error" },
		{
			headers: {
				"set-cookie": await twoFactorSessionStorage.destroySession(session),
			},
		},
	);

const sessionExpiredMessage =
	"Two-factor authentication session expired. Please login again.";

export const loader = async ({ request }: Route.LoaderArgs) => {
	const { session, challengeToken } = await getTwoFactorSession(request);
	if (!challengeToken)
		throw await redirectToLogin(session, sessionExpiredMessage);
	return {};
};

export const meta = () => [{ title: "Two-Factor Authentication | Ryot" }];

export const action = async ({ request }: Route.ActionArgs) => {
	const formData = await request.formData();
	const { session, challengeToken } = await getTwoFactorSession(request);

	if (!challengeToken) return redirectToLogin(session, sessionExpiredMessage);

	const submission = parseWithZod(formData, {
		schema: verifyTwoFactorSchema,
	});

	if (submission.status !== "success") {
		return data({} as const, {
			headers: await createToastHeaders({
				type: "error",
				message: "Invalid form data",
			}),
		});
	}

	const { verifyTwoFactor } = await serverGqlService.request(
		VerifyTwoFactorDocument,
		{
			input: {
				challengeToken,
				code: submission.value.code,
				method: submission.value.method,
			},
		},
	);

	if (verifyTwoFactor.__typename === "ApiKeyResponse") {
		const destroySessionCookie =
			await twoFactorSessionStorage.destroySession(session);
		const authHeaders = await getCookiesForApplication(
			request,
			verifyTwoFactor.apiKey,
		);
		return redirect($path("/"), {
			headers: combineHeaders(authHeaders, {
				"set-cookie": destroySessionCookie,
			}),
		});
	}

	return match(verifyTwoFactor.error)
		.with(VerifyTwoFactorErrorVariant.SessionExpired, () =>
			redirectToLogin(session, sessionExpiredMessage),
		)
		.with(VerifyTwoFactorErrorVariant.AccountDisabled, () =>
			redirectToLogin(session, "This account has been disabled."),
		)
		.with(VerifyTwoFactorErrorVariant.Invalid, async () =>
			data({} as const, {
				headers: await createToastHeaders({
					type: "error",
					message: "Invalid verification code. Please try again.",
				}),
			}),
		)
		.with(VerifyTwoFactorErrorVariant.RateLimited, async () =>
			data({} as const, {
				headers: await createToastHeaders({
					type: "error",
					message:
						"Too many attempts. Please wait a few seconds and try again.",
				}),
			}),
		)
		.exhaustive();
};

const verifyTwoFactorSchema = z.object({
	code: z.string(),
	method: z.enum(UserTwoFactorVerifyMethod),
});

export default function Page() {
	const [form, fields] = useForm({});
	const [code, setCode] = useState("");
	const [useBackupCode, setUseBackupCode] = useState(false);

	return (
		<Container size="xs" style={{ display: "flex", alignItems: "center" }}>
			<Stack>
				<Text size="xl" fw="bold" ta="center" mb="md">
					Two-Factor Authentication
				</Text>
				<Text size="sm" c="dimmed" ta="center" mb="lg">
					{useBackupCode
						? "Enter one of your backup codes to continue"
						: "Enter the 6-digit code from your authenticator app"}
				</Text>
				<Form method="POST" {...getFormProps(form)}>
					<input
						type="hidden"
						name="method"
						value={
							useBackupCode
								? UserTwoFactorVerifyMethod.BackupCode
								: UserTwoFactorVerifyMethod.Totp
						}
					/>
					{!useBackupCode ? (
						<Center>
							<PinInput
								{...getInputProps(fields.code, { type: "number" })}
								autoFocus
								length={6}
								value={code}
								onChange={setCode}
							/>
						</Center>
					) : (
						<TextInput
							{...getInputProps(fields.code, { type: "text" })}
							required
							autoFocus
							value={code}
							label="Backup Code"
							placeholder="Enter backup code"
							error={fields.code.errors?.[0]}
							onChange={(e) => setCode(e.target.value)}
						/>
					)}
					<Button
						mt="lg"
						w="100%"
						type="submit"
						disabled={
							(!useBackupCode && code.length !== 6) ||
							(useBackupCode && !code.trim())
						}
					>
						Verify & Continue
					</Button>
				</Form>
				<Button
					size="compact-xs"
					variant="transparent"
					onClick={() => {
						setUseBackupCode(!useBackupCode);
						setCode("");
					}}
				>
					{useBackupCode
						? "Use authenticator app instead"
						: "Use backup code instead"}
				</Button>
				<Anchor component={Link} to="/auth" ta="center">
					Back to login
				</Anchor>
			</Stack>
		</Container>
	);
}
