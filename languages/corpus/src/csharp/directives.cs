#define TRACE_ROUTES
#nullable enable
namespace App.People;

using System;

#region Parsing
public static class Parsing
{
#pragma warning disable CS0168
    public static int ReadCount(string s)
    {
        try
        {
            var empty = Array.Empty<string>();
            return int.Parse(s) + Parse<int>(s) + empty.Length;
        }
        catch (FormatException ex)
        {
#if TRACE_ROUTES
            Console.WriteLine(ex.Message);
#elif DEBUG
            Console.Error.WriteLine(ex);
#else
            _ = ex;
#endif
            return 0;
        }
    }
#pragma warning restore CS0168

    static T Parse<T>(string s) where T : IParsable<T> => T.Parse(s, null);
}
#endregion
