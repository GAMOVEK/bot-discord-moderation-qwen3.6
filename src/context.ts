import type { DB } from './db/index.js';

export interface AppContext {
  db: DB;
}