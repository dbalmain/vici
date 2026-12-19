namespace App.Names;

// `record` is an identifier leaf, so the type and the local keep their
// scopes. `from` and `var` are keyword tokens wrapped in an identifier,
// so a type or a local of that spelling stays a variable.
public record record(int X);

public class from
{
    public int N { get; init; }

    public int Value
    {
        get { return N; }
        set { int ignored = value; }
    }
}

public static class Samples
{
    public static int Run(from item)
    {
        int record = item.N;
        int value = item.Value;
        var var = record + value;
        int from = 3;
        int where = 4;
        int select = 5;
        int yield = 6;
        string get = "g";
        int async = 7;
        return var + from + where + select + yield + get.Length;
    }
}
