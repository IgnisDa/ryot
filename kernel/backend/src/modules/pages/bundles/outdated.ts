import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
} from "@ryot-io/plugin-client-contract";
import { sql, type SQLWrapper } from "drizzle-orm";

import { clientArtifact } from "#schema/tables/client-artifacts";

export const isOutdatedArtifact = (hash: SQLWrapper) =>
	sql<boolean>`exists (select 1 from ${clientArtifact} where ${clientArtifact.hash} = ${hash} and (${clientArtifact.format} <> ${CLIENT_ARTIFACT_FORMAT} or ${clientArtifact.apiVersion} <> ${CLIENT_API_VERSION} or ${clientArtifact.bridgeVersion} <> ${CLIENT_BRIDGE_PROTOCOL_VERSION} or ${clientArtifact.compilerVersion} <> ${CLIENT_COMPILER_VERSION}))`;
