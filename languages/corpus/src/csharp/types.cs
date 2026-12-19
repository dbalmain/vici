namespace App.Catalog;

public interface IClock
{
    DateTime Now { get; }
}

public enum Color
{
    Red = 1,
    Green,
    Blue,
}

public readonly struct Point
{
    public double X { get; }
    public double Y { get; }

    public Point(double x, double y)
    {
        X = x;
        Y = y;
    }

    public double Length => Math.Sqrt(X * X + Y * Y);
}

public record Person(string Name, int Age);

public class WallClock : IClock
{
    public DateTime Now => DateTime.UtcNow;

    public Person Owner { get; }

    public WallClock(Person owner)
    {
        Owner = owner;
    }
}
