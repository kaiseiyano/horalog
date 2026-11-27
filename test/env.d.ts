declare namespace Cloudflare {
	interface Env {
		// Test-only binding added in vitest.config.mts.
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
	}
}
