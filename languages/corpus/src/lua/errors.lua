local function parse_port(text)
  local port = tonumber(text)
  if not port then
    error({ code = "EINVAL", message = "not a number: " .. tostring(text) })
  end
  if port < 1 or port > 65535 then
    error("port out of range", 2)
  end
  return port
end

local ok, err = pcall(parse_port, "http")
if not ok then
  print(type(err) == "table" and err.code or err)
end

local function handler(msg)
  return debug.traceback(tostring(msg), 2)
end

print(xpcall(parse_port, handler, "99999"))
print(select("#", pcall(error)))
