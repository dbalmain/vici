defmodule Geometry.Shape do
  @moduledoc """
  Shapes and their areas.
  """
  @type t :: %__MODULE__{name: String.t(), sides: non_neg_integer()}
  defstruct name: "", sides: 0

  @doc "Area of a circle."
  @spec area({:circle, number()}) :: float()
  def area({:circle, r}), do: :math.pi() * r * r
  def area({:square, s}) when is_number(s), do: s * s

  defp helper(x), do: x

  defmacro twice(expr) do
    quote do
      unquote(expr)
      unquote(expr)
    end
  end
end

defprotocol Describe do
  def describe(value)
end

defimpl Describe, for: Geometry.Shape do
  def describe(%{name: name}), do: "shape #{name}"
end

alias Geometry.Shape, as: S
import Enum, only: [map: 2]
require Logger
use GenServer

defmodule Guards do
  @moduledoc false
  @doc false
  defguard is_even(n) when is_integer(n) and rem(n, 2) == 0
  defguard present(x) when not is_nil(x)

  def area(shape) do
    case shape do
      %Geometry.Shape{name: name} -> name
      %{kind: :circle, r: r} -> 3.14 * r * r
      _ -> nil
    end
  end

  def name(map), do: map.key
end
