-- Lua 5.4 local attributes.
local LIMIT <const> = 64

local function open_log(path)
  local fh = assert(io.open(path, "a"))
  return setmetatable({ fh = fh }, {
    __close = function(self) self.fh:close() end,
  })
end

do
  local log <close> = open_log("/tmp/app.log")
  for n = 1, LIMIT do
    if n % 16 == 0 then
      log.fh:write(("checkpoint %d\n"):format(n))
    end
  end
end
