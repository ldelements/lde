#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { restApiRoot } from '@lde/search-api-rest';
import { configFromEnvironment } from './config.js';
import { createSearchApiServer } from './server.js';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

try {
  const config = configFromEnvironment(process.env);
  const server = await createSearchApiServer(config);
  const port = await server.start();
  const served = [
    ...(config.surfaces.includes('graphql') ? [config.graphqlEndpoint] : []),
    ...(config.surfaces.includes('rest')
      ? [
          restApiRoot({
            apiVersion: config.restApiVersion,
            // configFromEnvironment requires it whenever REST is served.
            baseUrl: config.publicUrl!,
          }),
        ]
      : []),
  ];
  console.info(
    `@lde/search-api-server ${version} serving ${served.join(' and ')} on port ${port}.`,
  );
  const shutdown = (signal: string): void => {
    console.info(`Received ${signal}; shutting down.`);
    void server.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
