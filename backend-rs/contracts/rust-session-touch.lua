-- Partial update of a session record (backend-rs/ARCHITECTURE.md §16; #597 §1, #1610 FP-2). Both backends run this
-- script, byte for byte (Java keeps a copy its tests compare). KEYS[1] the record, KEYS[2] the user's index;
-- ARGV = { nowMillis, idleMillis, absoluteMillis, cutoverMillis (0: none), carryMillis, field, value, field, value, ... }.
-- Returns 0 without writing when the record is gone (a revoke is never undone), else sets the fields given
-- (lastActive only moves forward), then the TTL: min(lastActive + idle, (clockFrom or started) + absolute, and for a login
-- started before the cut-over, cut-over + carry) - now, deleting the record
-- and its index entry once that isn't positive (returns 0 then too). Returns 1 when the record lives on.
if redis.call('EXISTS', KEYS[1]) == 0 then
  return 0
end
local now, idle, absolute = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3])
local cutover, carry = tonumber(ARGV[4]), tonumber(ARGV[5])

-- "2026-12-20T10:00:00.000Z" (exactly this shape) as epoch milliseconds; nil for anything else
local function millis(at)
  if not at then return nil end
  local y, mo, d, h, mi, s, ms = string.match(at, '^(%d%d%d%d)%-(%d%d)%-(%d%d)T(%d%d):(%d%d):(%d%d)%.(%d%d%d)Z$')
  if not y then return nil end
  y, mo, d = tonumber(y), tonumber(mo), tonumber(d)
  if mo <= 2 then y = y - 1 end                               -- days from civil (Howard Hinnant's algorithm)
  local era = math.floor(y / 400)
  local yoe = y - era * 400
  local mp = (mo + 9) % 12
  local doy = math.floor((153 * mp + 2) / 5) + d - 1
  local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
  local days = era * 146097 + doe - 719468
  return ((days * 24 + tonumber(h)) * 60 + tonumber(mi)) * 60000 + tonumber(s) * 1000 + tonumber(ms)
end

for i = 6, #ARGV, 2 do
  local field, value = ARGV[i], ARGV[i + 1]
  if field == 'lastActive' then
    local current = redis.call('HGET', KEYS[1], 'lastActive')
    if not current or value > current then                  -- the fixed shape compares as text
      redis.call('HSET', KEYS[1], field, value)
    end
  else
    redis.call('HSET', KEYS[1], field, value)
  end
end

local started = millis(redis.call('HGET', KEYS[1], 'started'))
local active = millis(redis.call('HGET', KEYS[1], 'lastActive')) or started
local clock = millis(redis.call('HGET', KEYS[1], 'clockFrom')) or started  -- #618: a 1.4.3 login's 14 days start here
local id = string.match(KEYS[1], ':([0-9a-f]+)$')
if not started then                                         -- a record without a start can't be timed: it goes
  redis.call('DEL', KEYS[1])
  if id then redis.call('SREM', KEYS[2], id) end
  return 0
end
local ends = math.min(active + idle, clock + absolute)
if cutover and cutover > 0 and started < cutover then         -- #634: a login from before the cut-over ends with its carry
  ends = math.min(ends, cutover + carry)
end
if ends - now <= 0 then
  redis.call('DEL', KEYS[1])
  if id then redis.call('SREM', KEYS[2], id) end
  return 0
end
redis.call('PEXPIRE', KEYS[1], ends - now)
return 1
