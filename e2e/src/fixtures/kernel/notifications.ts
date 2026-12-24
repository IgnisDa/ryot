import type { ContractPayload } from "@ryot-io/contract/client";
import type { NotificationChannelId } from "@ryot-io/contract/schema/brands";
import { startFakeHttpServer } from "@ryot-io/testing/fake-http-server";

import type { Client } from "./auth";

type CreateNotificationChannelBody = ContractPayload<"notifications", "createChannel">;

export const createNotificationChannel = (client: Client, payload: CreateNotificationChannelBody) =>
	client.call((c) => c.notifications.createChannel({ payload }));

export const updateNotificationChannel = (
	client: Client,
	channelId: NotificationChannelId,
	payload: ContractPayload<"notifications", "updateChannel">,
) => client.call((c) => c.notifications.updateChannel({ payload, params: { channelId } }));

export const testNotificationChannels = (client: Client) =>
	client.call((c) => c.notifications.testChannels());

const respondToApprise = (url: URL) =>
	url.pathname.endsWith("/fail")
		? new Response("failed", { status: 500 })
		: Response.json({ ok: true });

export const startFakeAppriseServer = startFakeHttpServer(respondToApprise);

export const runSignalScheduleScan = (client: Client) =>
	client.adminCall((c) => c.testSupport.runSignalScheduleScan());
