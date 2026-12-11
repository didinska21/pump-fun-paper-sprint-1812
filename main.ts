// Pump.fun Paper Sprint entrypoint: selective mature-momentum bot.
// The strategy lives in strategy.ts; vendor/makefun-bot.ts is the kit SDK.
import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const bot = createStrategy(DEFAULT_PARAMS);
await runBot(bot);
