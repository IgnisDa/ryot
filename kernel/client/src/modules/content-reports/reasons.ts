import { ContentReportReason } from "@ryot-io/contract/modules/content-reports/schemas";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";

export const contentReportReasons = ContentReportReason.literals;

export const reportReasonMessages: Readonly<Record<ContentReportReason, Message>> = {
	other: kernelMessage("client.content-reports.reason.other"),
	sexual: kernelMessage("client.content-reports.reason.sexual"),
	violent: kernelMessage("client.content-reports.reason.violent"),
	hateful: kernelMessage("client.content-reports.reason.hateful"),
	illegal: kernelMessage("client.content-reports.reason.illegal"),
	misleading: kernelMessage("client.content-reports.reason.misleading"),
};
