import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '../..');
export const DATA_DIR = path.resolve(process.env.DATA_DIR ?? path.join(ROOT, 'data'));
export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const TEMPLATES_DIR = path.join(ROOT, 'server', 'templates');
export const CLIENT_DIST = path.join(ROOT, 'client', 'dist');

export const PORT = Number(process.env.PORT ?? 3001);
export const HOST = process.env.HOST ?? '0.0.0.0';
export const COMPILE_TIMEOUT_MS = Number(process.env.COMPILE_TIMEOUT_MS ?? 180_000);
/** Max size of a single uploaded file. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
