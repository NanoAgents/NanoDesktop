// Compiled once in the Windows E2E fixture before the controlled app starts.
// UI Automation stays rooted in the toolbar child selected by capture-webview.
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Automation;

internal static class OwnedToolbar
{
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);

    private static void RequireOwnedWebView(IntPtr hwnd, uint processId)
    {
        uint owner;
        const string webView = "WRY_WEBVIEW";
        var name = new StringBuilder(webView.Length + 2);
        if (GetWindowThreadProcessId(hwnd, out owner) == 0 || owner != processId ||
            GetClassName(hwnd, name, name.Capacity) == 0 || name.ToString() != webView)
            throw new InvalidOperationException("The owned toolbar window changed.");
    }

    private static AutomationElement Find(AutomationElement root, string name)
    {
        return root.FindFirst(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.NameProperty, name));
    }

    private static string Flag(bool value) { return value ? "true" : "false"; }

    [MTAThread]
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length != 3 || (args[2] != "state" && args[2] != "close"))
                throw new ArgumentException("Expected owned toolbar handle, pid and state or close.");
            var hwnd = new IntPtr(long.Parse(args[0]));
            var processId = uint.Parse(args[1]);
            RequireOwnedWebView(hwnd, processId);
            var root = AutomationElement.FromHandle(hwnd);
            var button = Find(root, "Close browser panel");
            var address = Find(root, "Website address");
            bool visible = button != null && !button.Current.IsOffscreen;
            bool focused = address != null && address.Current.HasKeyboardFocus;
            RequireOwnedWebView(hwnd, processId);
            if (args[2] == "close")
            {
                if (!visible) throw new InvalidOperationException("The owned browser panel is not visible.");
                ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
            }
            Console.WriteLine("{" +
                "\"closeButtonFound\":" + Flag(button != null) +
                ",\"closeButtonVisible\":" + Flag(visible) +
                ",\"addressFound\":" + Flag(address != null) +
                ",\"addressFocused\":" + Flag(focused) + "}");
            return 0;
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine(exception.Message);
            return 1;
        }
    }
}
