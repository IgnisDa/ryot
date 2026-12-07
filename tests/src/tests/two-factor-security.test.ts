import { createHmac, randomBytes } from "node:crypto";
import {
	CompleteTwoFactorSetupDocument,
	InitiateTwoFactorSetupDocument,
	LoginUserDocument,
	UpdateUserDocument,
	UserDetailsDocument,
	UserTwoFactorVerifyMethod,
	VerifyTwoFactorDocument,
	VerifyTwoFactorErrorVariant,
} from "@ryot/generated/graphql/backend/graphql";
import { getGraphqlClient, TEST_ADMIN_ACCESS_TOKEN } from "src/utils";
import { describe, expect, it } from "vitest";
import { registerPasswordUser } from "../setup/authentication-fixtures";

const TOTP_STEP_SECONDS = 30;
const RATE_LIMIT_WAIT_MS = 5500;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const decodeBase32 = (input: string) => {
	let bits = "";
	for (const char of input.replace(/=+$/, ""))
		bits += BASE32_ALPHABET.indexOf(char).toString(2).padStart(5, "0");
	const bytes = bits.match(/.{8}/g) ?? [];
	return Buffer.from(bytes.map((byte) => Number.parseInt(byte, 2)));
};

const totpForStep = (secret: string, step: number) => {
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(step));
	const hmac = createHmac("sha1", decodeBase32(secret))
		.update(counter)
		.digest();
	const offset = hmac[hmac.length - 1] & 0x0f;
	const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
	return (binary % 1_000_000).toString().padStart(6, "0");
};

const startOfFreshStep = async () => {
	const secondsIntoStep = (Date.now() / 1000) % TOTP_STEP_SECONDS;
	if (secondsIntoStep > TOTP_STEP_SECONDS - 10)
		await sleep((TOTP_STEP_SECONDS - secondsIntoStep + 1) * 1000);
	return Math.floor(Date.now() / 1000 / TOTP_STEP_SECONDS);
};

describe("Two-factor authentication security regressions", () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);

	const registerUserWithTwoFactor = async () => {
		const user = await registerPasswordUser(client);
		const headers = { Authorization: `Bearer ${user.apiKey}` };
		const { initiateTwoFactorSetup } = await client.request(
			InitiateTwoFactorSetupDocument,
			{},
			headers,
		);
		const secret = initiateTwoFactorSetup.secret;
		const setupStep = await startOfFreshStep();
		const { completeTwoFactorSetup } = await client.request(
			CompleteTwoFactorSetupDocument,
			{ input: { totpCode: totpForStep(secret, setupStep) } },
			headers,
		);
		return {
			...user,
			secret,
			setupStep,
			backupCodes: completeTwoFactorSetup.backupCodes,
		};
	};

	const loginForChallenge = async (username: string, password: string) => {
		const { loginUser } = await client.request(LoginUserDocument, {
			input: { password: { username, password } },
		});
		if (loginUser.__typename !== "TwoFactorLoginChallenge")
			throw new Error(`Expected 2FA challenge, got ${loginUser.__typename}`);
		return loginUser.challengeToken;
	};

	const verify = async (
		challengeToken: string,
		code: string,
		method = UserTwoFactorVerifyMethod.Totp,
	) => {
		const { verifyTwoFactor } = await client.request(VerifyTwoFactorDocument, {
			input: { code, method, challengeToken },
		});
		return verifyTwoFactor;
	};

	const expectError = (
		result: Awaited<ReturnType<typeof verify>>,
		error: VerifyTwoFactorErrorVariant,
	) => {
		expect(result).toEqual({ __typename: "VerifyTwoFactorError", error });
	};

	it("does not reveal the user id or accept codes without a password-backed challenge", async () => {
		const user = await registerUserWithTwoFactor();
		const nextCode = totpForStep(user.secret, user.setupStep + 1);

		const { loginUser } = await client.request(LoginUserDocument, {
			input: { password: { username: user.username, password: user.password } },
		});
		expect(loginUser.__typename).toBe("TwoFactorLoginChallenge");
		expect(JSON.stringify(loginUser)).not.toContain(user.userId);

		for (const challengeToken of [user.userId, randomBytes(32).toString("hex")])
			expectError(
				await verify(challengeToken, nextCode),
				VerifyTwoFactorErrorVariant.SessionExpired,
			);
		expectError(
			await verify(
				user.userId,
				user.backupCodes[0],
				UserTwoFactorVerifyMethod.BackupCode,
			),
			VerifyTwoFactorErrorVariant.SessionExpired,
		);

		const challengeToken = await loginForChallenge(
			user.username,
			user.password,
		);
		const result = await verify(challengeToken, nextCode);
		if (result.__typename !== "ApiKeyResponse")
			throw new Error(`Expected session, got ${result.__typename}`);
		const { userDetails } = await client.request(
			UserDetailsDocument,
			{},
			{ Authorization: `Bearer ${result.apiKey}` },
		);
		expect(userDetails.__typename === "UserDetails" && userDetails.id).toBe(
			user.userId,
		);
	});

	it("rejects replayed TOTP codes and reused challenges", async () => {
		const user = await registerUserWithTwoFactor();
		const setupCode = totpForStep(user.secret, user.setupStep);
		const nextCode = totpForStep(user.secret, user.setupStep + 1);

		const firstChallenge = await loginForChallenge(
			user.username,
			user.password,
		);
		expectError(
			await verify(firstChallenge, setupCode),
			VerifyTwoFactorErrorVariant.Invalid,
		);
		await sleep(RATE_LIMIT_WAIT_MS);
		expect((await verify(firstChallenge, nextCode)).__typename).toBe(
			"ApiKeyResponse",
		);
		expectError(
			await verify(firstChallenge, nextCode),
			VerifyTwoFactorErrorVariant.SessionExpired,
		);

		await sleep(RATE_LIMIT_WAIT_MS);
		const secondChallenge = await loginForChallenge(
			user.username,
			user.password,
		);
		expectError(
			await verify(secondChallenge, nextCode),
			VerifyTwoFactorErrorVariant.Invalid,
		);
	});

	it("allows each backup code to be used only once", async () => {
		const user = await registerUserWithTwoFactor();
		const [backupCode] = user.backupCodes;

		const firstChallenge = await loginForChallenge(
			user.username,
			user.password,
		);
		expect(
			(
				await verify(
					firstChallenge,
					backupCode,
					UserTwoFactorVerifyMethod.BackupCode,
				)
			).__typename,
		).toBe("ApiKeyResponse");

		await sleep(RATE_LIMIT_WAIT_MS);
		const secondChallenge = await loginForChallenge(
			user.username,
			user.password,
		);
		expectError(
			await verify(
				secondChallenge,
				backupCode,
				UserTwoFactorVerifyMethod.BackupCode,
			),
			VerifyTwoFactorErrorVariant.Invalid,
		);
	});

	it("refuses to finish a pending login for an account disabled after the password step", async () => {
		const user = await registerUserWithTwoFactor();
		const challengeToken = await loginForChallenge(
			user.username,
			user.password,
		);

		await client.request(UpdateUserDocument, {
			input: {
				isDisabled: true,
				userId: user.userId,
				adminAccessToken: TEST_ADMIN_ACCESS_TOKEN,
			},
		});

		expectError(
			await verify(
				challengeToken,
				totpForStep(user.secret, user.setupStep + 1),
			),
			VerifyTwoFactorErrorVariant.AccountDisabled,
		);
	});

	it("invalidates a challenge after repeated wrong codes", async () => {
		const user = await registerUserWithTwoFactor();
		const challengeToken = await loginForChallenge(
			user.username,
			user.password,
		);

		for (let attempt = 0; attempt < 5; attempt++) {
			if (attempt > 0) await sleep(RATE_LIMIT_WAIT_MS);
			expectError(
				await verify(challengeToken, "000000"),
				VerifyTwoFactorErrorVariant.Invalid,
			);
		}
		await sleep(RATE_LIMIT_WAIT_MS);
		expectError(
			await verify(
				challengeToken,
				totpForStep(user.secret, user.setupStep + 1),
			),
			VerifyTwoFactorErrorVariant.SessionExpired,
		);
	});
});
