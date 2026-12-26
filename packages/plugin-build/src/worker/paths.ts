declare module "bun" {
	interface Env {
		readonly RYOT_WORKER_DIRECTORY?: string;
	}
}

export const packagedWorkerDirectory = process.env.RYOT_WORKER_DIRECTORY;
export const compilerResolutionRoot = packagedWorkerDirectory ? process.cwd() : import.meta.dir;
