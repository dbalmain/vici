#define TRACE_ROUTES
#undef LEGACY
namespace App.Core.People
{
    [System.Obsolete("use Person2")]
    public class Person : System.IEquatable<Person>
    {
        private System.Collections.Generic.List<int> ids = new System.Collections.Generic.List<int>();

        public bool Equals(Person other) => other is not null;

        public int Pick(int debugVal, int traceVal)
        {
            int x =
#if DEBUG
                debugVal
#elif TRACE
                traceVal
#endif
                ;
#if DEBUG && !TRACE
            x++;
#endif
            var t = typeof(System.Action<int>);
            var n = Enumerable.Empty<int>();
            return x + ids.Count + System.Linq.Enumerable.Count<int>(ids);
        }
    }
}
