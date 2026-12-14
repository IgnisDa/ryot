import { expect, it } from "bun:test";

import { testKernelText } from "@ryot-io/kernel-messages/testing";

import { backupRunFailureNotice } from "./presentation";

const renderedNotice = (...args: Parameters<typeof backupRunFailureNotice>) => {
	const { label, detail } = backupRunFailureNotice(...args);
	return { label: testKernelText(label), detail: testKernelText(detail) };
};

it.each(["entry-too-large", "total-size-exceeded", "entry-count-exceeded"] as const)(
	"presents %s as a safety limit rather than archive damage",
	(issue) => {
		expect(renderedNotice({ issue, code: "archive-invalid" })).toEqual<unknown>({
			label: "Backup too large",
			detail: "This backup is too large to restore. Nothing in your account was changed.",
		});
	},
);

it("retains the damaged-archive notice for failed integrity checks", () => {
	expect(renderedNotice({ code: "archive-invalid", issue: "checksum-mismatch" })).toEqual<unknown>({
		label: "Archive damaged",
		detail:
			"This archive was damaged or incomplete, so nothing was changed. Download the backup again and retry.",
	});
});

it("names the release a backup from a newer Ryot needs", () => {
	expect(renderedNotice({ release: "11.2.0", code: "ryot-upgrade-required" })).toEqual<unknown>({
		label: "Newer Ryot needed",
		detail:
			"This backup was made with a newer version of Ryot, so nothing was changed. Restore it once this server runs Ryot 11.2.0 or later.",
	});
});
