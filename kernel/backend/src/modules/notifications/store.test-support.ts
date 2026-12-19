import { Effect, Layer } from "effect";

import { NotificationDeliveryRepository } from "./delivery-repository";
import { NotificationsRepository } from "./repository";

type Deliveries = NotificationDeliveryRepository["Service"];

export const notificationStoreLayer = Layer.merge(
	NotificationsRepository.layer,
	NotificationDeliveryRepository.layer,
);

export const createNotificationChannel = (
	input: Parameters<NotificationsRepository["Service"]["createForUser"]>[0],
) => Effect.flatMap(NotificationsRepository, (channels) => channels.createForUser(input));

export const notificationDeliveries = (notificationId: Parameters<Deliveries["deliveries"]>[0]) =>
	Effect.flatMap(NotificationDeliveryRepository, (deliveries) =>
		deliveries.deliveries(notificationId),
	);

export const findNotificationDelivery = (notificationId: Parameters<Deliveries["find"]>[0]) =>
	Effect.flatMap(NotificationDeliveryRepository, (deliveries) => deliveries.find(notificationId));

export const claimNotificationDelivery = (input: Parameters<Deliveries["claim"]>[0]) =>
	Effect.flatMap(NotificationDeliveryRepository, (deliveries) => deliveries.claim(input));
