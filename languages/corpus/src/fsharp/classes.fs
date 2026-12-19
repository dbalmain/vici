namespace Geometry

open System

[<AbstractClass>]
type Shape(name: string) =
    member _.Name = name
    abstract Area: float
    override this.ToString() = sprintf "%s (%.2f)" this.Name this.Area

type Circle(radius: float) =
    inherit Shape("circle")
    override _.Area = Math.PI * radius ** 2.0

type Rect(w: float, h: float) =
    inherit Shape("rect")
    let mutable scale = 1.0
    member val Label = "" with get, set
    member _.Scale with get () = scale and set v = scale <- v
    override _.Area = w * h * scale
    static member Square(side) = Rect(side, side)

type IRenderer =
    abstract Render: Shape -> string

type TextRenderer() =
    interface IRenderer with
        member _.Render shape = shape.ToString()

    interface IDisposable with
        member _.Dispose() = ()
