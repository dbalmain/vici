namespace App.Text;

public static class Messages
{
    public static string Greet(string name, int n)
    {
        var spoken = $"hello {name}, n={n,4:0.##}";
        var path = @"c:\temp\note.txt";
        var raw = """
            raw "quotes" and {braces}
            """;
        var holes = $$"""
            value is {{name}}
            """;
        var escaped = "line\n\u0041";
        var mark = '\n';
        var shown = true;
        var hex = 0x2A;
        return spoken + path + raw + holes + escaped + mark + hex + (shown ? 1 : 0);
    }
}
