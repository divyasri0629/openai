import { buildApp } from './app.js';

async function main() {
  const ctx = await buildApp();
  ctx.startWorkers();

  await ctx.app.listen({ port: ctx.config.port, host: ctx.config.host });
  ctx.app.log.info(
    `Tomato backend listening on http://${ctx.config.host}:${ctx.config.port} (docs: /docs, eval_hooks: ${ctx.config.enableEvalHooks})`,
  );

  let closing = false;
  const handleSignal = async (signal: string) => {
    if (closing) return;
    closing = true;
    ctx.app.log.info(`Received ${signal}, shutting down gracefully...`);
    try {
      await ctx.shutdown();
      process.exit(0);
    } catch (err) {
      ctx.app.log.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void handleSignal('SIGINT'));
  process.on('SIGTERM', () => void handleSignal('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start Tomato backend:', err);
  process.exit(1);
});
