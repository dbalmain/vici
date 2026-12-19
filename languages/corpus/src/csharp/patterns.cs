namespace App.Match;

public record Person(string Name, int Age);

public static class Describe
{
    public static string Of(object item) => item switch
    {
        Person { Name: "Ada", Age: > 0 } person => person.Name,
        [var head, .. var tail] => head?.ToString() ?? "empty",
        int n when n > 0 => "positive",
        null => "none",
        _ => "other",
    };

    public static bool Adult(object item) => item is Person { Age: >= 18 };

    public static bool Positive(object item) => item is int and > 0;

    public static string AsText(object item)
    {
        var person = item as Person;
        return person is null ? "missing" : person.Name;
    }

    public static int Double(int n)
    {
        System.Func<int, int> typed = (int x) => x * 2;
        return typed(n);
    }
}
