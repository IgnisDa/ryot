export const integrationLots = ["yank", "sink", "push", "browser"] as const;

export type IntegrationLot = (typeof integrationLots)[number];
