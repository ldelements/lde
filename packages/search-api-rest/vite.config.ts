/// <reference types='vitest' />
import { defineConfig, mergeConfig } from 'vite';
import baseConfig from '../../vite.base.config.js';

export default mergeConfig(
  baseConfig,
  defineConfig({
    root: __dirname,
    cacheDir: '../../node_modules/.vite/packages/search-api-rest',
    test: {
      coverage: {
        exclude: ['test/fixtures.ts'],
        thresholds: {
          functions: 100,
          lines: 98.02,
          branches: 92.51,
          statements: 98.13,
        },
      },
    },
  }),
);
