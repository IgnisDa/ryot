import { $ } from "bun";

const compose = ["docker", "compose", "-f", "infrastructure/development/docker-compose.yml"];
if (Bun.argv[2] === "up") {
	await $`${compose} up --detach --wait --wait-timeout 120 ryot-db ryot-s3`;
	await $`${compose} run --rm --no-deps ryot-s3-init`;
} else if (Bun.argv[2] === "down") {
	await $`${compose} down`;
} else {
	throw new Error("Expected up or down");
}
