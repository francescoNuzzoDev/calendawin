using System.Runtime.InteropServices;
using CalendaWin.Widget;
using WinRT;

ComWrappersSupport.InitializeComWrappers();

// Diagnostics: CalendaWin.Widget.exe -TestIcs <file.ics> <output.txt>
// Parses a calendar and writes the events and the three card sizes, without the Widgets board.
if (args.Length == 3 && args[0] == "-TestIcs")
{
    var now = DateTime.Now;
    var events = CalendarService.Parse(File.ReadAllText(args[1]), now.Date.AddDays(-1), now.Date.AddDays(45))
        .OrderBy(e => e.Start).ThenByDescending(e => e.AllDay).ToList();
    var sb = new System.Text.StringBuilder();
    foreach (var e in events) sb.AppendLine($"{e.Start:yyyy-MM-dd HH:mm} -> {e.End:yyyy-MM-dd HH:mm} allDay={e.AllDay} | {e.Title} | {e.Location}");
    foreach (var size in new[] { Microsoft.Windows.Widgets.WidgetSize.Small, Microsoft.Windows.Widgets.WidgetSize.Medium, Microsoft.Windows.Widgets.WidgetSize.Large })
    {
        sb.AppendLine($"--- {size}");
        sb.AppendLine(Cards.Agenda(size, events, now, now, null));
    }
    File.WriteAllText(args[2], sb.ToString());
    return;
}

// Store package: the desktop app runs this to read or change "Start with Windows"
// (an MSIX StartupTask, which Electron cannot reach). The answer is the exit code:
// 0 off, 1 on, 2 turned off by the user in Task Manager or by policy, 3 not available.
if (args.Length == 2 && args[0] == "-StartupTask")
{
    Environment.Exit(await StartupTaskState(args[1]));
}

static async Task<int> StartupTaskState(string action)
{
    try
    {
        var task = await Windows.ApplicationModel.StartupTask.GetAsync("CalendaWinStartup");
        var state = action switch
        {
            "enable" => await task.RequestEnableAsync(),
            "disable" => Disable(task),
            _ => task.State,
        };
        return state switch
        {
            Windows.ApplicationModel.StartupTaskState.Enabled or Windows.ApplicationModel.StartupTaskState.EnabledByPolicy => 1,
            Windows.ApplicationModel.StartupTaskState.Disabled => 0,
            _ => 2,
        };
    }
    catch (Exception ex)
    {
        Log.Write($"StartupTask {action} failed: {ex.Message}");
        return 3; // not packaged, or the task is not in the manifest
    }

    static Windows.ApplicationModel.StartupTaskState Disable(Windows.ApplicationModel.StartupTask t)
    {
        t.Disable();
        return t.State;
    }
}

// The Widgets host starts us with this argument (see AppxManifest.xml).
// Started any other way there is nothing to do: the widget lives in the Widgets board.
if (!args.Contains("-RegisterProcessAsComServer"))
{
    return;
}

Log.Write("COM server starting");
var clsid = typeof(WidgetProvider).GUID;
var factory = new WidgetProviderFactory();
int hr = Native.CoRegisterClassObject(
    ref clsid,
    Marshal.GetComInterfaceForObject(factory, typeof(IClassFactory)),
    Native.CLSCTX_LOCAL_SERVER,
    Native.REGCLS_MULTIPLEUSE,
    out uint cookie);
if (hr < 0)
{
    Log.Write($"CoRegisterClassObject failed: 0x{hr:X8}");
    Marshal.ThrowExceptionForHR(hr);
}

// Stay alive until the last widget instance is removed from the board
WidgetProvider.NoWidgetsLeft.WaitOne();
Native.CoRevokeClassObject(cookie);
Log.Write("COM server stopping");
