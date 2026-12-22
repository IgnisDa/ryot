import {
	GenerateAuthTokenDocument,
	GetPasswordChangeSessionDocument,
	LoginUserDocument,
	ProcessAccessLinkDocument,
	SetPasswordViaSessionDocument,
	UpdateUserDocument,
	UserDetailsDocument,
} from "@ryot/generated/graphql/backend/graphql";
import {
	createCollection,
	getGraphqlClient,
	TEST_ADMIN_ACCESS_TOKEN,
} from "src/utils";
import { describe, expect, it } from "vitest";
import {
	getSessionId,
	registerPasswordUser,
} from "../setup/authentication-fixtures";
import {
	countUnexpiredSessions,
	createTestAccessLink,
	disableDuringTokenIssuance,
} from "../setup/security-database";

describe("Disabled account security", () => {
	const url = process.env.API_BASE_URL as string;
	const client = getGraphqlClient(url);
	const headers = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` });
	const details = (apiKey: string) =>
		client.request(UserDetailsDocument, {}, headers(apiKey));
	const issueToken = (apiKey: string) =>
		client.request(GenerateAuthTokenDocument, {}, headers(apiKey));
	const expectInvalidSession = async (apiKey: string) => {
		const { userDetails } = await details(apiKey);
		expect(userDetails.__typename).toBe("UserDetailsError");
	};
	const setDisabled = (userId: string, isDisabled: boolean) =>
		client.request(UpdateUserDocument, {
			input: { userId, isDisabled, adminAccessToken: TEST_ADMIN_ACCESS_TOKEN },
		});

	it("revokes all credentials for the disabled account and requires a fresh login after reactivation", async () => {
		const user = await registerPasswordUser(client);
		const id = createTestAccessLink(user.userId);
		const other = await registerPasswordUser(client);
		const { generateAuthToken } = await issueToken(user.apiKey);
		const { processAccessLink } = await client.request(
			ProcessAccessLinkDocument,
			{ input: { id } },
		);
		if (processAccessLink.__typename !== "ProcessAccessLinkResponse")
			throw new Error("Expected an access-link session");
		const { getPasswordChangeSession } = await client.request(
			GetPasswordChangeSessionDocument,
			{
				input: {
					userId: user.userId,
					adminAccessToken: TEST_ADMIN_ACCESS_TOKEN,
				},
			},
		);
		const login = () =>
			client.request(LoginUserDocument, {
				input: {
					password: { username: user.username, password: user.password },
				},
			});
		const tokens = [user.apiKey, generateAuthToken, processAccessLink.apiKey];
		for (const token of tokens)
			expect((await details(token)).userDetails).toMatchObject({
				id: user.userId,
				__typename: "UserDetails",
			});

		await setDisabled(user.userId, true);
		expect(countUnexpiredSessions(user.userId)).toBe(0);
		for (const token of tokens) await expectInvalidSession(token);
		await expect(issueToken(user.apiKey)).rejects.toThrow("NO_USER_ID");
		await expect(
			createCollection(url, generateAuthToken, "Disabled user collection"),
		).rejects.toThrow("NO_USER_ID");
		expect((await login()).loginUser).toMatchObject({
			__typename: "LoginError",
			error: "ACCOUNT_DISABLED",
		});
		expect((await details(other.apiKey)).userDetails).toMatchObject({
			id: other.userId,
			__typename: "UserDetails",
		});
		const { processAccessLink: revoked } = await client.request(
			ProcessAccessLinkDocument,
			{ input: { id } },
		);
		expect(revoked).toMatchObject({ error: "REVOKED" });
		await expect(
			client.request(SetPasswordViaSessionDocument, {
				input: {
					password: user.password,
					sessionId: getSessionId(getPasswordChangeSession.passwordChangeUrl),
				},
			}),
		).rejects.toThrow("Password change session not found or expired");

		await setDisabled(user.userId, false);
		for (const token of tokens) await expectInvalidSession(token);
		expect((await login()).loginUser.__typename).toBe("ApiKeyResponse");
	});

	it("blocks concurrent token issuance and rejects unexpired sessions left by older versions", async () => {
		const user = await registerPasswordUser(client);
		await expect(
			disableDuringTokenIssuance(user.userId, () => issueToken(user.apiKey)),
		).rejects.toThrow("Account disabled or unavailable");

		expect(countUnexpiredSessions(user.userId)).toBe(1);
		await expectInvalidSession(user.apiKey);
		await expect(issueToken(user.apiKey)).rejects.toThrow("NO_USER_ID");
		await setDisabled(user.userId, false);
		expect(countUnexpiredSessions(user.userId)).toBe(0);
		await expectInvalidSession(user.apiKey);
	});

	it("rejects a token request authenticated before disablement even if the account is active again", async () => {
		const user = await registerPasswordUser(client);
		await expect(
			disableDuringTokenIssuance(
				user.userId,
				() => issueToken(user.apiKey),
				"reactivated",
			),
		).rejects.toThrow("SESSION_EXPIRED");
		expect(countUnexpiredSessions(user.userId)).toBe(0);
		await expectInvalidSession(user.apiKey);
		const { loginUser } = await client.request(LoginUserDocument, {
			input: { password: { username: user.username, password: user.password } },
		});
		if (loginUser.__typename !== "ApiKeyResponse")
			throw new Error("Expected a fresh login after reactivation");
		const { generateAuthToken } = await issueToken(loginUser.apiKey);
		expect((await details(generateAuthToken)).userDetails).toMatchObject({
			id: user.userId,
		});
	});

	it("rejects access-link redemption across disablement and reactivation", async () => {
		const user = await registerPasswordUser(client);
		const id = createTestAccessLink(user.userId);
		await expect(
			disableDuringTokenIssuance(
				user.userId,
				() => client.request(ProcessAccessLinkDocument, { input: { id } }),
				"reactivated",
			),
		).rejects.toThrow("SESSION_EXPIRED");
		expect(countUnexpiredSessions(user.userId)).toBe(0);
	});
});
