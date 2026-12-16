-- A Java login becomes a Rust session (#597 C1; backend-rs/ARCHITECTURE.md §16), at once, so a page's burst of
-- requests carrying the same Java cookie ends up with one Rust session, not several. Both backends keep this script
-- byte for byte (Java's copy is compared by its tests).
-- KEYS = { mapping, record, index, javaExpires, converted }:
--   mapping     vclubroom:rs:handoff:<java id>     the new cookie, raw, for 120 s: the burst's other requests reuse it
--   record      vclubroom:rs:session:<hash>        the Rust session (a HASH, §16)
--   index       vclubroom:rs:user:<user id>        the person's Rust sessions
--   javaExpires vclubroom:session:sessions:expires:<java id>  Spring's own "still alive" key
--   converted   vclubroom:rs:converted:<java id>   the mark Java reads: this login now lives on as <hash>
-- ARGV = { cookie, hash, recordTtlMillis, mappingTtlMillis, field, value, field, value, ... }
-- Returns the cookie to give the browser (this call's, or the one an earlier call of the burst made), or false when
-- the Java session has already expired for Spring (its hash lingers a few minutes after): never converted then. Also
-- false once the burst's 120 s are over for a login converted before (#1793 B: once): it lives on as that Rust session
-- or not at all, and an ended one never comes back as a new one.
local existing = redis.call('GET', KEYS[1])
if existing then
  return existing
end
if redis.call('EXISTS', KEYS[5]) == 1 then
  return false
end
local javaTtl = redis.call('PTTL', KEYS[4])
if javaTtl == -2 then
  return false
end
local recordTtl, mappingTtl = tonumber(ARGV[3]), tonumber(ARGV[4])
if not recordTtl or recordTtl <= 0 or not mappingTtl or mappingTtl <= 0 or #ARGV < 6 or #ARGV % 2 ~= 0 then
  return redis.error_reply('rust-session-convert: bad arguments')
end
local fields = {}
for i = 5, #ARGV do
  fields[#fields + 1] = ARGV[i]
end
redis.call('HSET', KEYS[2], unpack(fields))
redis.call('PEXPIRE', KEYS[2], recordTtl)
redis.call('SADD', KEYS[3], ARGV[2])
redis.call('SET', KEYS[1], ARGV[1], 'PX', mappingTtl)
-- the mark lives as long as the Java session could (-1: no expiry set, so as long as the record)
if javaTtl > 0 then
  redis.call('SET', KEYS[5], ARGV[2], 'PX', math.max(javaTtl, mappingTtl))
else
  redis.call('SET', KEYS[5], ARGV[2], 'PX', recordTtl)
end
return ARGV[1]
