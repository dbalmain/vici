-- A small queue module, returned as a table.
local M = {}

local insert, remove = table.insert, table.remove

--- Create an empty queue.
-- @return table
function M.new()
  return { first = 1, last = 0, items = {} }
end

function M.push(queue, value)
  queue.last = queue.last + 1
  queue.items[queue.last] = value
end

function M.pop(queue)
  if queue.first > queue.last then
    return nil, "queue is empty"
  end
  local value = queue.items[queue.first]
  queue.items[queue.first] = nil
  queue.first = queue.first + 1
  return value
end

--[[
  size() counts what is left. It is O(1): the queue keeps
  both ends instead of shifting items down on every pop.
]]
function M.size(queue)
  return queue.last - queue.first + 1
end

function M.is_empty(queue)
  if queue.first > queue.last then return true else return false end
end

return M
