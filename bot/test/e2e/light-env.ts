// Track LT1: the light-* e2e run on bds-light (udp/19214, docker/compose.light.yml: flat, difficulty normal), through
// the builder's harness (build-truth.ts). This module is imported before build-truth.ts and points its BUILD_BDS_*
// at bds-light unless LIGHT_BDS_* say otherwise (ES modules run their imports in order, so build-truth reads these).
//
// Env: LIGHT_BDS_HOST (127.0.0.1), LIGHT_BDS_PORT (19214), LIGHT_BDS_CONTAINER (bds-light), LIGHT_VERBOSE=1.
process.env.BUILD_BDS_HOST = process.env.LIGHT_BDS_HOST ?? '127.0.0.1';
process.env.BUILD_BDS_PORT = process.env.LIGHT_BDS_PORT ?? '19214';
process.env.BUILD_BDS_CONTAINER = process.env.LIGHT_BDS_CONTAINER ?? 'bds-light';
if (process.env.LIGHT_VERBOSE === '1') process.env.BUILD_VERBOSE = '1';

export const LIGHT_CONTAINER = process.env.BUILD_BDS_CONTAINER;
