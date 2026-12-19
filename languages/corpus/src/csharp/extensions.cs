namespace App.Numbers;

public static class IntExtensions
{
    public static bool IsEven(this int n) => n % 2 == 0;

    extension(int n)
    {
        public bool IsOdd => n % 2 != 0;
    }
}
