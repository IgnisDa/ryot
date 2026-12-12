import { Context, Layer } from "effect";

import { agentGuidance } from "./agent-guidance.generated";

export class AgentGuidance extends Context.Service<AgentGuidance, string>()(
	"@ryot-io/kernel-backend/modules/agent-tools/guidance/AgentGuidance",
) {
	static readonly layer = Layer.succeed(this, agentGuidance);
}
