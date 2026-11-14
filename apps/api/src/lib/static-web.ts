import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance } from 'fastify';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Serves the built web app (apps/web/dist) from the API, so a hosted demo is a single service on one
 * origin. Files that exist are sent as they are; any other GET outside /api returns index.html so the
 * client-side router can handle the path. Unknown /api paths still get a JSON 404.
 */
export function serveWebApp(app: FastifyInstance, distDirectory: string): void {
  const root = resolve(distDirectory);
  const indexFile = resolve(root, 'index.html');

  app.setNotFoundHandler(async (request, reply) => {
    const path = request.url.split('?')[0] ?? '/';
    if ((request.method !== 'GET' && request.method !== 'HEAD') || path.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not found' });
    }

    let file = resolve(root, '.' + decodeURIComponent(path));
    if (!(file === root || file.startsWith(root + sep)) || !(await isFile(file))) file = indexFile;

    const immutable = file.startsWith(resolve(root, 'assets') + sep);
    return reply
      .header('content-type', CONTENT_TYPES[extname(file)] ?? 'application/octet-stream')
      .header('cache-control', immutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      .send(createReadStream(file));
  });
}
