import { TTLCache } from "@isaacs/ttlcache";

import type { TProductTypes } from "~/drizzle/schema.server";

const commonTtl = 5 * 60_000;

const cancellationCache = new TTLCache<string, boolean>({ ttl: commonTtl });

export const setCancellation = (purchaseId: string) => cancellationCache.set(purchaseId, true);

export const getCancellation = (purchaseId: string) => cancellationCache.get(purchaseId);

export const revokeCancellation = (purchaseId: string) => cancellationCache.delete(purchaseId);

const purchaseInProgressCache = new TTLCache<string, boolean>({ ttl: commonTtl });

export const setPurchaseInProgress = (customerId: string, product: TProductTypes) =>
	purchaseInProgressCache.set(`${customerId}:${product}`, true);

export const getPurchaseInProgress = (customerId: string, product: TProductTypes) =>
	purchaseInProgressCache.has(`${customerId}:${product}`);

export const revokePurchaseInProgress = (customerId: string, product: TProductTypes) =>
	purchaseInProgressCache.delete(`${customerId}:${product}`);
