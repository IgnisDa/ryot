const KiB = 1024;
const MiB = 1024 * KiB;

export const SANDBOX_COMPILER_LIMITS = {
	concurrency: 2,
	cpuTimeMs: 5_000,
	// Below the sandbox execution timeout, so an overloaded host reports the compiler as unavailable.
	timeoutMs: 20_000,
	diagnosticCount: 100,
	javascriptBytes: MiB,
	responseBytes: 8 * MiB,
	memoryBytes: 768 * MiB,
	sourceBytes: 256 * KiB,
	idleTimeoutMs: 300_000,
	memoryPollIntervalMs: 5,
	manifestBytes: 16 * KiB,
	startupTimeoutMs: 30_000,
	diagnosticBytes: 256 * KiB,
	recycleMemoryBytes: 512 * MiB,
	goMemoryLimitBytes: 256 * MiB,
	executionAnalysisSteps: 100_000,
} as const;

/** A plugin package job compiles every script and the manifest module of one package. */
export const PLUGIN_PACKAGE_COMPILER_LIMITS = {
	queueSize: 4,
	concurrency: 1,
	cpuTimeMs: 120_000,
	timeoutMs: 180_000,
	idleTimeoutMs: 60_000,
	sourceBytes: 16 * MiB,
	responseBytes: 64 * MiB,
	memoryPollIntervalMs: 5,
	startupTimeoutMs: 30_000,
	memoryBytes: 3 * 1024 * MiB,
	goMemoryLimitBytes: 1024 * MiB,
	recycleMemoryBytes: 1536 * MiB,
} as const;
