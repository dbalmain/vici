-- A Neovim configuration fragment.
local opt = vim.opt

opt.number = true
opt.relativenumber = true
opt.shiftwidth = 2
opt.expandtab = true
opt.wildignore:append({ "*.o", "node_modules/*" })

vim.g.mapleader = " "

local map = function(mode, lhs, rhs, desc)
  vim.keymap.set(mode, lhs, rhs, { silent = true, desc = desc })
end

map("n", "<leader>w", "<cmd>write<cr>", "Save buffer")
map({ "n", "v" }, "<leader>y", '"+y', "Yank to clipboard")

vim.api.nvim_create_autocmd("TextYankPost", {
  group = vim.api.nvim_create_augroup("highlight_yank", { clear = true }),
  callback = function()
    vim.highlight.on_yank({ timeout = 150 })
  end,
})
