namespace App.Meters;

public delegate void Changed(object sender, int reading);

public sealed class Meter
{
    public const int MaxReading = 10_000;
    public int Reading { get; private set; }
    public string Name { get; init; } = "";
    public string Label => Name + ":" + Reading;
    public event Changed OnChanged;

    public string this[int index] => Name;

    public void Add(int delta)
    {
        Reading = Math.Min(MaxReading, Reading + delta);
        OnChanged?.Invoke(this, Reading);
    }
}
