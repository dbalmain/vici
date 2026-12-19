namespace App.Work;

using System;
using System.IO;

public static class Runner
{
    public static int Sum(TextReader reader)
    {
        using var owned = reader;
        var total = 0;
        try
        {
            string line;
            while ((line = owned.ReadLine()) != null)
            {
                foreach (var part in line.Split(','))
                {
                    if (int.TryParse(part, out var n))
                        total += n;
                }
            }
        }
        catch (InvalidOperationException ex) when (ex.Message.Length > 0)
        {
            throw new InvalidOperationException("failed", ex);
        }
        finally
        {
            total += Local(0);
        }
        return total;

        int Local(int n) => n + total;
    }
}
