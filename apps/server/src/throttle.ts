import type { Redis } from 'ioredis';

export type Throttle = {
  /** Counts one attempt and returns the total for the current window. */
  hit(key: string, windowSeconds: number): Promise<number>;
  reset(key: string): Promise<void>;
};

// Atomic, so parallel requests cannot all read a count below the limit.
const script = `local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return count`;

export const redisThrottle = (redis: Redis): Throttle => ({
  async hit(key, windowSeconds) {
    return Number(await redis.eval(script, 1, `renderhub:throttle:${key}`, windowSeconds));
  },
  async reset(key) {
    await redis.del(`renderhub:throttle:${key}`);
  },
});
