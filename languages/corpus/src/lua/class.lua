-- Prototype-style classes with metatables.
local Account = {}
Account.__index = Account

function Account.new(owner, balance)
  local self = setmetatable({}, Account)
  self.owner = owner
  self.balance = balance or 0
  return self
end

function Account:deposit(amount)
  assert(amount > 0, "deposit must be positive")
  self.balance = self.balance + amount
end

function Account:withdraw(amount)
  if amount > self.balance then
    error(string.format("insufficient funds: %d > %d", amount, self.balance))
  end
  self.balance = self.balance - amount
end

local Savings = setmetatable({}, { __index = Account })
Savings.__index = Savings

function Savings.new(owner, balance, rate)
  local self = Account.new(owner, balance)
  self.rate = rate
  return setmetatable(self, Savings)
end

function Savings:accrue()
  self:deposit(self.balance * self.rate)
end

local acct = Savings.new("ada", 100, 0.05)
acct:accrue()
print(acct.owner, acct.balance)
