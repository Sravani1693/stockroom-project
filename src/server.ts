import { app } from './app';
import { prisma } from './db';
import { attachLive } from './live';

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, '0.0.0.0', () => {
  console.log('StockRoom API listening on port ' + port);
});
const live = attachLive(server);

async function shutdown(signal: string): Promise<void> {
  console.log(signal + ' received; shutting down');
  // Closes open live connections as well as the HTTP server; otherwise they would hold shutdown up.
  void live.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
