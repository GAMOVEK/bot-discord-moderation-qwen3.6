import 'dotenv/config';

export interface Config {
  readonly token: string;
  readonly databasePath: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const token = env.DISCORD_TOKEN;
  if (!token) {
    throw new Error('DISCORD_TOKEN is required: copy .env.example to .env and set your bot token.');
  }
  return {
    token,
    databasePath: env.DATABASE_PATH ?? 'data/modbot.db',
  };
}