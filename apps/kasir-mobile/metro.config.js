const http = require('node:http');
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(projectRoot);

// Pantau monorepo root & @sahabat/shared agar perubahan kontrak terbaca Metro
config.watchFolders = Array.from(
  new Set([
    ...(config.watchFolders || []),
    monorepoRoot,
    path.resolve(monorepoRoot, 'packages/shared'),
  ])
);

config.resolver = config.resolver || {};
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// Isolasi penuh dari apps/gudang-mobile dan artifact backend/web lainnya
const existingBlockList = config.resolver.blockList
  ? Array.isArray(config.resolver.blockList)
    ? config.resolver.blockList
    : [config.resolver.blockList]
  : [];

config.resolver.blockList = [
  ...existingBlockList,
  /[/\\]apps[/\\]gudang-mobile[/\\].*/,
  /[/\\]apps[/\\]api[/\\]\.cache[/\\].*/,
  /[/\\]apps[/\\]api[/\\]uploads[/\\].*/,
  /[/\\]apps[/\\]api[/\\]logs[/\\].*/,
  /[/\\]apps[/\\]api[/\\]dist[/\\].*/,
  /[/\\]apps[/\\]admin-web[/\\]dist[/\\].*/,
  /[/\\]\.turbo[/\\].*/,
];

const BACKEND_TARGET = process.env.EXPO_BACKEND_PROXY_TARGET || 'http://127.0.0.1:5000';

/**
 * Proxy dev `/api/*` dan `/health` melalui Metro ke Backend API lokal.
 */
const prevEnhanceMiddleware = config.server?.enhanceMiddleware;

config.server = {
  ...config.server,
  enhanceMiddleware: (metroMiddleware, metroServer) => {
    const baseMiddleware = prevEnhanceMiddleware
      ? prevEnhanceMiddleware(metroMiddleware, metroServer)
      : metroMiddleware;

    return (req, res, next) => {
      const url = req.url || '';
      const isApiRoute =
        url === '/api' ||
        url.startsWith('/api/') ||
        url.startsWith('/api?') ||
        url === '/health' ||
        url.startsWith('/health?');

      if (!isApiRoute) {
        return baseMiddleware(req, res, next);
      }

      let targetUrl;
      try {
        targetUrl = new URL(url, BACKEND_TARGET);
      } catch {
        return baseMiddleware(req, res, next);
      }

      const headers = { ...req.headers };
      headers.host = targetUrl.host;
      if (req.socket?.remoteAddress) {
        headers['x-forwarded-for'] = req.socket.remoteAddress;
      }

      const proxyReq = http.request(
        {
          protocol: targetUrl.protocol,
          hostname: targetUrl.hostname,
          port: targetUrl.port || 80,
          method: req.method,
          path: targetUrl.pathname + targetUrl.search,
          headers,
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        }
      );

      proxyReq.on('error', (err) => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        }
        res.end(
          JSON.stringify({
            success: false,
            code: 'BACKEND_UNREACHABLE',
            message: `Backend API lokal (${BACKEND_TARGET}) belum merespons: ${err.message}`,
          })
        );
      });

      req.pipe(proxyReq, { end: true });
    };
  },
};

module.exports = config;
