import { Container, getContainer } from '@cloudflare/containers';

/**
 * Scale-to-zero Cloudflare Container gateway wrapping the notebooklm-py FastAPI app.
 * Injects Cloudflare secrets into the container environment securely at boot.
 */
export class NotebookLmBridgeContainer extends Container {
  defaultPort = 8080;
  sleepAfter = '10m';

  constructor(ctx, env) {
    super(ctx, env);
    this.envVars = {
      NOTEBOOKLM_AUTH_JSON: env.NOTEBOOKLM_AUTH_JSON || '',
      NOTEBOOKLM_BRIDGE_SECRET: env.NOTEBOOKLM_BRIDGE_SECRET || '',
      BRIDGE_RUNTIME_LABEL: 'cloudflare-container',
    };
  }
}

export default {
  async fetch(request, env) {
    const container = getContainer(env.NOTEBOOKLM_CONTAINER, 'singleton');
    return container.fetch(request);
  },
};
