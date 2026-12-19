namespace App.Outer
{
    namespace Inner
    {
        public class Marker
        {
            public string Name { get; set; } = "inner";

            public string Qualified() => Name;
        }
    }

    public class Host
    {
        public Inner.Marker Open() => new Inner.Marker { Name = "host" };
    }
}
