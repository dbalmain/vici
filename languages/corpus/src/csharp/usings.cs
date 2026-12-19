using System.Collections.Generic;
using static System.Math;
using IO = System.IO;
using IntList = List<int>;
using Sys = global::System;

namespace App.Billing;

public static class Paths
{
    public static string Root => IO.Path.GetTempPath();

    public static int ClampCount(int count) => Max(0, count);

    public static IntList Ids(int count)
    {
        var ids = new IntList();
        for (var i = 0; i < ClampCount(count); i++)
            ids.Add(i);
        return ids;
    }

    public static Sys.String Label => "billing";
}
