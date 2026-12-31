import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

/**
 * Gives every build an ID of its own, both inside the bundle (`__APP_VERSION__`) and
 * next to it in version.json. An open page is out of date once the two differ.
 */
function buildVersion(): Plugin {
  const version = new Date().toISOString();
  return {
    name: 'build-version',
    config: () => ({ define: { __APP_VERSION__: JSON.stringify(version) } }),
    // Only runs for builds, not on the dev server.
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
    },
  };
}

export default defineConfig({ plugins: [buildVersion()] });
