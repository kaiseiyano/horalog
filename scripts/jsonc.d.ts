// bun imports JSON-with-comments files directly. This tells TypeScript what wrangler.jsonc looks like to the scripts.
declare module "*/wrangler.jsonc" {
	const config: {
		name: string;
		vars?: Record<string, string | undefined>;
	};
	export default config;
}
