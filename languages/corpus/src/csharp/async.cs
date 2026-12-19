namespace App.Load;

using System.Threading.Tasks;

public sealed class Loader
{
    public async Task<string> ReadAsync(int delay)
    {
        await Task.Delay(delay);
        return await TagAsync("ok");
    }

    private static async Task<string> TagAsync(string body)
    {
        string Local() => "load:" + body;
        await Task.Yield();
        return Local();
    }
}
