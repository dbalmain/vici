using System;

class Probe
{
    int Size() => new System.Collections.Generic.List<int>().Count;

    T Get<T>(object obj) => (T)obj;

    void Run(Probe obj)
    {
        var n = obj.Get<int>(this);
        var m = System.Linq.Enumerable.Empty<int>();
        bool flag = n > 0;
        if (!flag) return;
#if DEBUG && !TRACE
        Console.WriteLine(n);
#endif
    }
}
