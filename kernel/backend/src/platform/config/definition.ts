import {
	booleanField,
	defineConfig,
	enumField,
	group,
	integerField,
	stringField,
} from "@ryot-io/config";

const scheduler = group(
	{ label: "Scheduler", description: "Scheduler settings" },
	{
		infrequentCronJobsSchedule: stringField({
			defaultValue: "0 0 * * *",
			label: "Infrequent cron jobs schedule",
			envKey: "SCHEDULER_INFREQUENT_CRON_JOBS_SCHEDULE",
			description: "Cron expression used by plugin crons assigned to the infrequent tier",
		}),
		disableDispatchers: booleanField({
			defaultValue: false,
			label: "Disable dispatchers",
			envKey: "SCHEDULER_DISABLE_DISPATCHERS",
			description:
				"Disable automatic scheduler dispatchers (the frequent/infrequent cron tiers and plugin manifest crons)",
		}),
		frequentCronJobsSchedule: stringField({
			defaultValue: "every 5 minutes",
			label: "Frequent cron jobs schedule",
			envKey: "SCHEDULER_FREQUENT_CRON_JOBS_SCHEDULE",
			description:
				"Interval phrase for the frequent cron tier; runs are aligned to interval boundaries rather than to process start time",
		}),
	},
);

const users = group(
	{ label: "Users", description: "User account settings" },
	{
		demoAccountId: stringField({
			label: "Demo account ID",
			envKey: "USERS_DEMO_ACCOUNT_ID",
			description: "Existing user ID used by the shared interactive demo",
		}),
		allowRegistration: booleanField({
			defaultValue: true,
			label: "Allow registration",
			envKey: "USERS_ALLOW_REGISTRATION",
			description: "Allow new users to register via email and password",
		}),
		disableLocalAuth: booleanField({
			defaultValue: false,
			label: "Disable local auth",
			envKey: "USERS_DISABLE_LOCAL_AUTH",
			description: "Disable local email/password authentication, requiring OIDC",
		}),
	},
);

const frontend = group(
	{ label: "Frontend", description: "Frontend display settings" },
	{
		oidcButtonLabel: stringField({
			label: "OIDC button label",
			envKey: "FRONTEND_OIDC_BUTTON_LABEL",
			description: "Label for the OIDC sign-in button",
		}),
	},
);

const database = group(
	{ label: "Database", description: "PostgreSQL connection settings" },
	{
		url: stringField({
			secret: true,
			label: "Database URL",
			envKey: "DATABASE_URL",
			validation: { required: true },
			description: "PostgreSQL connection string",
		}),
		connectionTimeoutMs: integerField({
			defaultValue: 10_000,
			label: "Connection timeout",
			envKey: "DATABASE_CONNECTION_TIMEOUT_MS",
			description:
				"Maximum milliseconds to wait when acquiring a PostgreSQL connection from the pool",
		}),
	},
);

const sandbox = group(
	{ label: "Sandbox", description: "Sandbox execution settings" },
	{
		memoryBudgetMiB: integerField({
			label: "Memory budget (MiB)",
			envKey: "SANDBOX_MEMORY_BUDGET_MIB",
			description:
				"Memory reserved for sandbox processes and runs, at most half of effective memory; derived as the smaller of 1536 MiB and that half when unset. It decides how many sandbox runs, background jobs and database connections run at once",
		}),
	},
);

const fileStorage = group(
	{ label: "File storage", description: "S3-compatible and local file storage" },
	{
		bucketName: stringField({
			label: "S3 bucket name",
			envKey: "FILE_STORAGE_S3_BUCKET_NAME",
			description: "Bucket that holds uploaded files",
		}),
		region: stringField({
			label: "S3 region",
			envKey: "FILE_STORAGE_S3_REGION",
			description: "Region of the bucket, if your storage provider needs one",
		}),
		secretAccessKey: stringField({
			secret: true,
			label: "S3 secret access key",
			envKey: "FILE_STORAGE_S3_SECRET_ACCESS_KEY",
			description: "Secret of the same access key",
		}),
		accessKeyId: stringField({
			secret: true,
			label: "S3 access key ID",
			envKey: "FILE_STORAGE_S3_ACCESS_KEY_ID",
			description: "ID of an access key that can read and write the bucket",
		}),
		localDir: stringField({
			hidden: true,
			defaultValue: "./storage",
			envKey: "FILE_STORAGE_LOCAL_DIR",
			label: "Local permanent directory",
			description: "Writable persistent directory for permanent local objects",
		}),
		url: stringField({
			label: "S3 URL",
			envKey: "FILE_STORAGE_S3_URL",
			description:
				"Address of your S3-compatible storage. Files go to S3 only when the URL, bucket name, access key ID and secret access key are all set",
		}),
		localTempDir: stringField({
			hidden: true,
			defaultValue: "./work",
			label: "Local working directory",
			envKey: "FILE_STORAGE_LOCAL_TEMP_DIR",
			description: "Directory used for temporary uploads, imports, and sandbox working files",
		}),
		userQuotaMiB: integerField({
			defaultValue: 10_240,
			label: "Per-user storage quota (MiB)",
			envKey: "FILE_STORAGE_USER_QUOTA_MIB",
			description:
				"Permanent storage each user may hold, counting stored files and uploads in progress; 0 removes the limit",
		}),
	},
);

const oidc = group(
	{ label: "OIDC", description: "OIDC provider" },
	{
		clientSecret: stringField({
			secret: true,
			label: "OIDC client secret",
			envKey: "SERVER_OIDC_CLIENT_SECRET",
			description: "Client secret your sign-in provider gave you",
		}),
		clientId: stringField({
			label: "OIDC client ID",
			envKey: "SERVER_OIDC_CLIENT_ID",
			description: "Client ID your sign-in provider gave you. Set all three OIDC variables or none",
		}),
		issuerUrl: stringField({
			label: "OIDC issuer URL",
			envKey: "SERVER_OIDC_ISSUER_URL",
			description: "Address of your sign-in provider, without /.well-known/openid-configuration",
		}),
	},
);

const smtp = group(
	{ label: "SMTP", description: "SMTP delivery settings" },
	{
		user: stringField({
			secret: true,
			label: "SMTP user",
			envKey: "SERVER_SMTP_USER",
			description: "User name for signing in to the email server",
		}),
		password: stringField({
			secret: true,
			label: "SMTP password",
			envKey: "SERVER_SMTP_PASSWORD",
			description: "Password for signing in to the email server",
		}),
		mailbox: stringField({
			label: "SMTP mailbox",
			envKey: "SERVER_SMTP_MAILBOX",
			defaultValue: "Ryot <no-reply@ryot.io>",
			description: "Name and address Ryot's email is sent from",
		}),
		server: stringField({
			label: "SMTP server",
			envKey: "SERVER_SMTP_SERVER",
			description:
				"Host name of the server that sends Ryot's email. Set the server, user and password together or not at all",
		}),
	},
);

const observability = group(
	{ label: "Observability", description: "Logging and telemetry export settings" },
	{
		otlp: group(
			{ label: "OTLP export", description: "OpenTelemetry Protocol export settings" },
			{
				endpoint: stringField({
					label: "OTLP endpoint",
					envKey: "OTEL_EXPORTER_OTLP_ENDPOINT",
					description: "Base URL for OTLP logs, traces, and metrics export",
				}),
				headers: stringField({
					secret: true,
					label: "OTLP headers",
					envKey: "OTEL_EXPORTER_OTLP_HEADERS",
					description:
						"Comma-separated key=value headers sent with OTLP exports, such as the API token a hosted collector requires",
				}),
			},
		),
		logging: group(
			{ label: "Logging", description: "Server log output settings" },
			{
				level: stringField({
					label: "Log level",
					defaultValue: "info",
					envKey: "SERVER_LOG_LEVEL",
					description: "Minimum log level for file and OTLP logs; console logs always use info",
				}),
				file: group(
					{ label: "Log file", description: "Rotating structured log file settings" },
					{
						path: stringField({
							label: "Log file path",
							envKey: "SERVER_LOG_FILE",
							defaultValue: "./logs/ryot.log",
							description: "File path for rotating structured logs",
						}),
						rotationSize: stringField({
							defaultValue: "10M",
							label: "Log rotation size",
							envKey: "SERVER_LOG_ROTATION_SIZE",
							description: "Maximum active log file size before rotation, such as 10M",
						}),
						rotationInterval: stringField({
							defaultValue: "1d",
							label: "Log rotation interval",
							envKey: "SERVER_LOG_ROTATION_INTERVAL",
							description: "UTC interval between log rotations, such as 1d",
						}),
					},
				),
			},
		),
	},
);

const server = group(
	{ label: "Server", description: "Server settings" },
	{
		oidc,
		smtp,
		proKey: stringField({
			secret: true,
			label: "Pro key",
			envKey: "SERVER_PRO_KEY",
			description: "Turns on Ryot Pro features",
		}),
		clientDir: stringField({
			hidden: true,
			defaultValue: "./client",
			label: "Client directory",
			envKey: "SERVER_CLIENT_DIR",
			description: "Directory containing the client application",
		}),
		disableNotifications: booleanField({
			defaultValue: false,
			label: "Disable notifications",
			envKey: "SERVER_DISABLE_NOTIFICATIONS",
			description: "Disable delivery of all notifications",
		}),
		disablePublications: booleanField({
			defaultValue: false,
			label: "Disable shared pages",
			envKey: "SERVER_DISABLE_PUBLICATIONS",
			description: "Disable publishing and visitor access to shared pages",
		}),
		proKeyVerificationUrl: stringField({
			hidden: true,
			label: "Pro key verification URL",
			envKey: "SERVER_PRO_KEY_VERIFICATION_URL",
			description: "URL used to verify the Pro key",
			defaultValue: "https://ryot.io/api/pro-key/verify",
		}),
		pluginsSystemDir: stringField({
			hidden: true,
			defaultValue: "./plugins",
			label: "System plugin directory",
			envKey: "SERVER_PLUGINS_SYSTEM_DIR",
			description:
				"Directory containing deployment-controlled system plugin archives; archives are not cryptographically authenticated",
		}),
		adminAccessToken: stringField({
			secret: true,
			label: "Admin access token",
			validation: { required: true },
			envKey: "SERVER_ADMIN_ACCESS_TOKEN",
			description:
				"Secret you enter to open Server administration. Changing it after setup signs everyone out and breaks existing file links",
		}),
		deployment: enumField({
			hidden: true,
			label: "Deployment",
			envKey: "SERVER_DEPLOYMENT",
			defaultValue: "self-hosted",
			choices: { kind: "static", values: [{ value: "self-hosted" }, { value: "cloud" }] },
			description:
				"Use self-hosted for your own server. Only the official Ryot Cloud service uses cloud.",
		}),
		egressAllowedNetworks: stringField({
			label: "Egress allowed networks",
			envKey: "SERVER_EGRESS_ALLOWED_NETWORKS",
			description:
				"Comma-separated CIDR networks that outbound requests from plugins, notifications, and OAuth may reach although they are loopback, private, or otherwise special-purpose, such as 192.168.1.0/24; link-local, metadata, multicast, and unspecified ranges cannot be allowed",
		}),
		assistant: group(
			{ label: "Assistant", description: "Instance default assistant provider" },
			{
				model: stringField({
					label: "Model",
					envKey: "SERVER_ASSISTANT_MODEL",
					description: "Provider model identifier",
				}),
				apiKey: stringField({
					secret: true,
					label: "API key",
					envKey: "SERVER_ASSISTANT_API_KEY",
					description: "Optional provider API key; omit for unauthenticated endpoints",
				}),
				maxOutputTokens: integerField({
					label: "Maximum output tokens",
					envKey: "SERVER_ASSISTANT_MAX_OUTPUT_TOKENS",
					description: "Most tokens the model may generate in one response. Defaults to 32000",
				}),
				imageInput: booleanField({
					defaultValue: false,
					label: "Image input",
					envKey: "SERVER_ASSISTANT_IMAGE_INPUT",
					description: "Whether the model accepts images, such as captures of plugin previews",
				}),
				baseUrl: stringField({
					label: "Base URL",
					envKey: "SERVER_ASSISTANT_BASE_URL",
					description:
						"Provider API base URL. For openai-compatible, include its API prefix, such as /v1; for anthropic, omit /v1",
				}),
				contextWindow: integerField({
					label: "Context window",
					envKey: "SERVER_ASSISTANT_CONTEXT_WINDOW",
					description:
						"Model context window in tokens; Ryo compacts older history before exceeding it. Defaults to 496000",
				}),
				api: enumField({
					label: "API",
					envKey: "SERVER_ASSISTANT_API",
					defaultValue: "openai-compatible",
					choices: {
						kind: "static",
						values: [{ value: "openai" }, { value: "openai-compatible" }, { value: "anthropic" }],
					},
					description:
						"Provider API: openai for OpenAI's Responses API, openai-compatible for other Chat Completions APIs, or anthropic for the Anthropic Messages API",
				}),
			},
		),
	},
);

export const appConfigDefinition = defineConfig(
	{
		users,
		server,
		sandbox,
		database,
		frontend,
		scheduler,
		fileStorage,
		observability,
		port: integerField({
			label: "Port",
			envKey: "PORT",
			defaultValue: 8000,
			description: "HTTP port the server listens on",
		}),
		nodeEnv: stringField({
			hidden: true,
			envKey: "NODE_ENV",
			label: "Node environment",
			defaultValue: "development",
			description: "Runtime environment name",
		}),
		timezone: stringField({
			envKey: "TZ",
			label: "Time zone",
			defaultValue: "Etc/GMT",
			description: "IANA time zone for scheduled plugin tasks, such as Europe/Amsterdam",
		}),
		disableTelemetry: booleanField({
			defaultValue: false,
			label: "Disable telemetry",
			envKey: "DISABLE_TELEMETRY",
			description: "Disable analytics prompts, collection and daily reporting",
		}),
		frontendUrl: stringField({
			label: "Frontend URL",
			envKey: "FRONTEND_URL",
			validation: { required: true },
			defaultValue: "https://app.ryot.io",
			description:
				"Exact origin users browse to; defines OAuth issuer and callbacks. HTTPS strongly recommended",
		}),
		umami: group(
			{ label: "Umami", description: "Umami analytics settings" },
			{
				hostUrl: stringField({
					label: "Umami host URL",
					envKey: "UMAMI_HOST_URL",
					description: "Origin of the Umami instance that receives analytics events",
				}),
				websiteId: stringField({
					label: "Umami website ID",
					envKey: "UMAMI_WEBSITE_ID",
					description: "Umami website identifier reported alongside analytics events",
				}),
			},
		),
		automations: group(
			{ label: "Automations", description: "Automation lifecycle limits and retention" },
			{
				maxDepth: integerField({
					defaultValue: 8,
					label: "Maximum depth",
					envKey: "AUTOMATIONS_MAX_DEPTH",
					description: "Maximum causal chain depth (1–64)",
				}),
				maxRuns: integerField({
					defaultValue: 100,
					label: "Maximum runs",
					envKey: "AUTOMATIONS_MAX_RUNS",
					description: "Maximum runs per root execution (1–10000)",
				}),
				retryWindowDays: integerField({
					defaultValue: 7,
					label: "Retry window",
					envKey: "AUTOMATIONS_RETRY_WINDOW_DAYS",
					description: "Executable and configuration retention in days (1–90)",
				}),
				batchMaxItems: integerField({
					defaultValue: 200,
					label: "Batch trigger size",
					envKey: "AUTOMATIONS_BATCH_MAX_ITEMS",
					description: "Maximum items in one batch change trigger (1–1000)",
				}),
				historyRetentionDays: integerField({
					defaultValue: 30,
					label: "History retention",
					envKey: "AUTOMATIONS_HISTORY_RETENTION_DAYS",
					description: "Automation history retention in days (1–365), at least the retry window",
				}),
			},
		),
	},
	{ description: "Application configuration" },
);
