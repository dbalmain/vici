module Shop.Domain

open System

/// A product's stock-keeping unit.
type Sku = Sku of string

type Money = { Amount: decimal; Currency: string }

type Line =
    { Sku: Sku
      Quantity: int
      UnitPrice: Money }

type OrderStatus =
    | Draft
    | Placed of placedAt: DateTime
    | Shipped of trackingId: string * carrier: string
    | Cancelled of reason: string

type Order =
    { Id: Guid
      Lines: Line list
      Status: OrderStatus }

let total (order: Order) =
    order.Lines
    |> List.sumBy (fun line -> decimal line.Quantity * line.UnitPrice.Amount)

let describe status =
    match status with
    | Draft -> "draft"
    | Placed at -> sprintf "placed %O" at
    | Shipped(id, carrier) -> $"shipped via {carrier} ({id})"
    | Cancelled reason when String.IsNullOrWhiteSpace reason -> "cancelled"
    | Cancelled reason -> "cancelled: " + reason
