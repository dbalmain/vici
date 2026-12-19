namespace App.Query;

using System.Linq;

public static class Numbers
{
    public static int[] Above(int[] left, int[] right, int min)
    {
        var paired =
            from x in left
            join y in right on x equals y
            where x > min
            orderby x descending
            select x * 2;
        return left
            .Where(x => x > min)
            .Select((x, i) => x + i)
            .ToArray();
    }
}
