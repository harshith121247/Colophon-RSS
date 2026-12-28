// Runs the feed fixture server for manual testing: `pnpm fixtures:serve`.
import { startFixtureServer } from '../fixture-server';

const port = Number(process.env.FIXTURE_PORT ?? 4010);
const server = await startFixtureServer(port);
console.log(`Fixture server listening at ${server.url}`);
console.log(`Try: curl -i ${server.url}/feeds/basic.xml`);

const shutdown = () => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
