import type { DatabaseCache, DB } from './db/index.js';

export interface AppContext {
  db: DB;
  cache: DatabaseCache;
}