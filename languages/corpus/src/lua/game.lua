-- A LÖVE game loop.
local player = { x = 400, y = 300, speed = 220, radius = 12 }
local enemies = {}

function love.load()
  love.window.setTitle("Dodge")
  math.randomseed(os.time())
end

local function spawn()
  enemies[#enemies + 1] = {
    x = math.random(0, love.graphics.getWidth()),
    y = -20,
    vy = math.random(80, 160),
  }
end

function love.update(dt)
  if love.keyboard.isDown("left") then player.x = player.x - player.speed * dt end
  if love.keyboard.isDown("right") then player.x = player.x + player.speed * dt end
  if math.random() < dt * 2 then spawn() end
  for i = #enemies, 1, -1 do
    local e = enemies[i]
    e.y = e.y + e.vy * dt
    if e.y > love.graphics.getHeight() + 20 then table.remove(enemies, i) end
  end
end

function love.draw()
  love.graphics.circle("fill", player.x, player.y, player.radius)
  for _, e in ipairs(enemies) do
    love.graphics.rectangle("line", e.x - 8, e.y - 8, 16, 16)
  end
end
