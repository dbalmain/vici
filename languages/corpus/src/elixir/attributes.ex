defmodule Config do
  @compile {:inline, size: 1}
  @behaviour GenServer
  @default_timeout 5_000
  @derive [Inspect]
  @impl true
  def init(state), do: {:ok, state}

  @impl GenServer
  def handle_call(:get, _from, state) do
    {:reply, state, state}
  end

  def timeout, do: @default_timeout
  def unicode_name, do: :ünïcode
  def keyword_list, do: [do: 1, else: 2]
end
