namespace App.Store;

public interface IEntity
{
    int Id { get; }
}

public sealed class Repo<T> where T : class, IEntity, new()
{
    public T? Find(int id) => default;

    public T Create() => new T();
}

public sealed class Pair<TLeft, TRight>
    where TLeft : notnull
    where TRight : struct
{
    public TLeft Left { get; }
    public TRight Right { get; }

    public Pair(TLeft left, TRight right)
    {
        Left = left;
        Right = right;
    }

    public TItem Second<TItem>(TItem[] items) where TItem : struct
    {
        return items.Length > 1 ? items[1] : default;
    }
}
