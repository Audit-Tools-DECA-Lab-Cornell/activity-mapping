// Vitest configuration for mobile test suites.
// Enables TypeScript path mapping resolution from tsconfig.json (@/*, @app/*, @contracts/*).
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		tsconfigPaths: true,
	},
});
