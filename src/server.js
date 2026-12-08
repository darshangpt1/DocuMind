import { createApp } from './app.js';
import { cfg } from './config.js';
import { close, log } from './db.js';
const server = createApp().listen(cfg.port, '0.0.0.0', () =>
  log('api_started', { port: cfg.port, provider: cfg.provider })
);
for (const sig of ['SIGTERM', 'SIGINT'])
  process.once(sig, () =>
    server.close(async () => {
      await close();
      process.exit(0);
    })
  );
