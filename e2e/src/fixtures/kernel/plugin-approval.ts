import type { ContractClient, ContractPathParams, ContractPayload } from "@ryot-io/contract/client";
import { assert } from "@ryot-io/testing/assert";
import { Effect } from "effect";

/** The approval of an archive's review as its inspection shows it. */
export const reviewedApproval = (
	c: ContractClient,
	payload: ContractPayload<"plugins", "inspect">,
) =>
	c.plugins
		.inspect({ payload })
		.pipe(Effect.map(({ review }) => ({ impact: review.impact, changes: review.changes })));

/** Installs as a first-party client with an approval it already holds. */
export const installWithApproval = (
	c: ContractClient,
	payload: ContractPayload<"plugins", "install">,
) =>
	Effect.gen(function* () {
		const installed = yield* c.plugins.install({ payload });
		assert(installed.status === "active", "Approved install stayed pending");
		return installed;
	});

/** Installs as a first-party client that approves the inspected review. */
export const approvedInstall = (
	c: ContractClient,
	payload: Omit<ContractPayload<"plugins", "install">, "approved">,
) =>
	reviewedApproval(c, { uploadToken: payload.uploadToken }).pipe(
		Effect.flatMap((approved) => installWithApproval(c, { ...payload, approved })),
	);

/** Updates a package as a first-party client that approves the inspected review. */
export const approvedPackageUpdate = (
	c: ContractClient,
	request: {
		readonly params: ContractPathParams<"plugins", "update">;
		readonly payload: Omit<ContractPayload<"plugins", "update">, "approved">;
	},
) =>
	Effect.gen(function* () {
		const approved = yield* reviewedApproval(c, {
			uploadToken: request.payload.uploadToken,
			installationId: request.params.installationId,
		});
		const updated = yield* c.plugins.update({
			params: request.params,
			payload: { ...request.payload, approved },
		});
		assert(updated.status === "active", "Approved package update stayed pending");
		return updated;
	});
