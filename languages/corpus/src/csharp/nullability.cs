#nullable enable
namespace App.People;

public sealed class Person
{
    public string? Nickname { get; set; }
    public int? Score { get; private set; }

    public string Display(string? title)
    {
        var label = title ?? Nickname ?? "anon";
        return label!.Trim();
    }

    public int Bump(int? delta)
    {
        Score ??= 0;
        var text = Score?.ToString();
        if (text is null)
            return Score ?? 0;
        Score += delta ?? 1;
        return Score.Value;
    }
}
