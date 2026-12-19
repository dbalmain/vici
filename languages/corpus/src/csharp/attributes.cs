namespace App.Orders;

using System;

/// <summary>An order that can be stored.</summary>
[Serializable]
public class Order
{
    /// <param name="id">The id the caller already knows.</param>
    [Obsolete("use Create")]
    public void Old(int id)
    {
        /* kept so existing callers still link */
    }

    // New orders go through Create.
    public static Order Create(int id) => new Order();
}
